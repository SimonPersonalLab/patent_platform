export type PatentFormulaNode =
  | { type: "term"; field: string; value: string }
  | { type: "not"; child: PatentFormulaNode }
  | { type: "and"; left: PatentFormulaNode; right: PatentFormulaNode }
  | { type: "or"; left: PatentFormulaNode; right: PatentFormulaNode };

/** SQL 与 OpenSearch 共用同一语法，避免两个后端改变布尔条件含义。 */
export function parsePatentFormula(
  formula: string,
  defaultTextField: "TIAB" | "FULL" = "TIAB",
): PatentFormulaNode {
  if (!formula.trim() || formula.length > 2000)
    throw new Error("检索式需为 1 至 2000 字");
  if ((formula.match(/"/g) || []).length % 2)
    throw new Error("检索式引号不匹配");
  const tokens = (formula.match(/"[^"\r\n]+"|[()=]|[^\s()=]+/g) || []).flatMap((token) => {
    if (token.startsWith('"')) return [token];
    if (/^[A-HY](?:OR[A-HY])+$/i.test(token)) return token.split(/(OR)/i);
    return token.split(/(?<=[\u4e00-\u9fff])(AND|OR|NOT)(?=[\u4e00-\u9fff])/i);
  });
  if (tokens.length > 250) throw new Error("检索式过于复杂");
  let position = 0;
  const peek = () => tokens[position]?.toUpperCase();
  const fields = new Set([
    "TIAB",
    "TIAB-DWPI",
    "TI",
    "AB",
    "CL",
    "DESC",
    "IPC",
    "CPC",
    "PA",
    "PN",
  ]);
  function atom(field: string): PatentFormulaNode {
    if (peek() === "NOT") {
      position++;
      return { type: "not", child: atom(field) };
    }
    if (tokens[position + 1] === "=") {
      const nextField = peek()!;
      if (!fields.has(nextField))
        throw new Error(
          "不支持字段，支持 TIAB-DWPI、TIAB、TI、AB、CL、DESC、IPC、CPC、PA、PN",
        );
      position += 2;
      return atom(nextField === "TIAB-DWPI" ? "TIAB" : nextField);
    }
    if (peek() === "(") {
      position++;
      const result = expression(field);
      if (peek() !== ")") throw new Error("检索式括号不匹配");
      position++;
      return result;
    }
    const value = tokens[position++];
    if (!value || ["AND", "OR", ")", "="].includes(value.toUpperCase()))
      throw new Error("检索式缺少关键词或运算符");
    const literal = value.replace(/^"|"$/g, "");
    const isIpc = /^[A-HY]\d{2}[A-Z](?:\d{1,4}(?:\/\d{2,6})?)?$/i.test(value);
    const resolvedField = field === "AUTO" ? (isIpc ? "IPC" : defaultTextField) : field;
    return { type: "term", field: resolvedField, value: literal };
  }
  function conjunction(field: string): PatentFormulaNode {
    let left = atom(field);
    while (peek() === "AND") {
      position++;
      left = { type: "and", left, right: atom(field) };
    }
    return left;
  }
  function expression(field: string): PatentFormulaNode {
    let left = conjunction(field);
    while (peek() === "OR") {
      position++;
      left = { type: "or", left, right: conjunction(field) };
    }
    return left;
  }
  const tree = expression("AUTO");
  if (position !== tokens.length)
    throw new Error("请用 AND、OR、NOT 和括号连接关键词，短语请使用英文双引号");
  return tree;
}

/** 工作台只执行用户给出的原式，不将分类号或 NOT 分支拆成全局筛选条件。 */
export function validateWorkbenchFormula(formula: string) {
  let hasPositiveTerm = false;
  function visit(node: PatentFormulaNode, negative = false) {
    if (node.type === "term") {
      if (!node.value.replace(/\*/g, "").trim())
        throw new Error("检索式中的词项不能为空或只有通配符");
      if (node.value.includes("*") && !["IPC", "CPC", "PA", "PN"].includes(node.field))
        throw new Error("文本字段不支持星号通配符，请使用短语或布尔运算");
      if (!negative) hasPositiveTerm = true;
    } else if (node.type === "not") {
      visit(node.child, !negative);
    } else {
      visit(node.left, negative);
      visit(node.right, negative);
    }
  }
  visit(parsePatentFormula(formula));
  if (!hasPositiveTerm) throw new Error("检索式需至少包含一个正向检索条件");
}

/** 兼容展示旧的无字段表达式；只调整字段包装，跨字段 OR 等手动逻辑原样保留。 */
export function standardizePatentFormula(formula: string) {
  if (/TIAB-DWPI\s*=/i.test(formula)) return formula;
  try {
    const tree = parsePatentFormula(formula);
    const factors = (node: PatentFormulaNode): PatentFormulaNode[] => node.type === "and" ? [...factors(node.left), ...factors(node.right)] : [node];
    const fields = (node: PatentFormulaNode): string[] => node.type === "term" ? [node.field] : node.type === "not" ? fields(node.child) : [...fields(node.left), ...fields(node.right)];
    const quote = (value: string) => `"${value.replace(/"/g, "")}"`;
    const render = (node: PatentFormulaNode): string => node.type === "term"
      ? node.field === "IPC" && /^[A-Z0-9/]+$/i.test(node.value) && !/^(AND|OR|NOT)$/i.test(node.value) ? node.value : quote(node.value)
      : node.type === "not" ? `(NOT ${render(node.child)})` : `(${render(node.left)} ${node.type.toUpperCase()} ${render(node.right)})`;
    const keyword: string[] = [], ipc: string[] = [];
    for (const factor of factors(tree)) {
      const scopes = new Set(fields(factor));
      if (scopes.size !== 1) return formula;
      if (scopes.has("TIAB")) keyword.push(render(factor));
      else if (scopes.has("IPC")) ipc.push(render(factor));
      else return formula;
    }
    if (!keyword.length) return formula;
    const result = `(TIAB-DWPI=(${keyword.join(" AND ")}))${ipc.length ? `AND(IPC=(${ipc.join(" AND ")}))` : ""}`;
    return result.length <= 2000 ? result : formula;
  } catch { return formula; }
}

/** 将受限布尔检索式编译为参数化 SQL，绝不执行用户提供的 SQL。 */
export function compilePatentFormula(formula: string, values: unknown[]) {
  function term(field: string, value: string) {
    if (field === "CL" || field === "DESC")
      throw new Error("权利要求及说明书检索需配置 OpenSearch");
    const literal = value
      .replace(/^"|"$/g, "")
      .replace(/[\\%_]/g, "\\$&")
      .replace(/\*/g, "%");
    values.push(
      field === "IPC" || field === "CPC"
        ? literal.replace(/\s/g, "") + "%"
        : `%${literal}%`,
    );
    const param = `$${values.length}`;
    if (field === "TIAB")
      return `(COALESCE(p.title::text, '') ILIKE ${param} OR COALESCE(p.abstract::text, '') ILIKE ${param})`;
    if (field === "TI" || field === "AB" || field === "PN")
      return `COALESCE(p.${field === "TI" ? "title" : field === "AB" ? "abstract" : "doc_number"}::text, '') ILIKE ${param}`;
    if (field === "PA")
      return `EXISTS (SELECT 1 FROM cnipa.patent_applicant fa WHERE fa.patent_id=p.id AND fa.name ILIKE ${param})`;
    const type = field.toLowerCase();
    return `EXISTS (SELECT 1 FROM cnipa.patent_${type} fc WHERE fc.patent_id=p.id AND regexp_replace(fc.${type}_code, '[[:space:]]+', '', 'g') ILIKE ${param})`;
  }
  function compile(node: PatentFormulaNode): string {
    if (node.type === "term") return term(node.field, node.value);
    if (node.type === "not") return `(NOT ${compile(node.child)})`;
    return `(${compile(node.left)} ${node.type.toUpperCase()} ${compile(node.right)})`;
  }
  return compile(parsePatentFormula(formula));
}
