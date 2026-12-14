@echo off
setlocal DisableDelayedExpansion
set "PATENT_EXPORT_ROOT=C:\Users\z21500367\Desktop\patentPlatform"
set "PATENT_EXPORT_NODE="
if exist "%PATENT_EXPORT_ROOT%\runtimes\node\node.exe" set "PATENT_EXPORT_NODE=%PATENT_EXPORT_ROOT%\runtimes\node\node.exe"
if not defined PATENT_EXPORT_NODE if exist "%PATENT_EXPORT_ROOT%\app\node.exe" set "PATENT_EXPORT_NODE=%PATENT_EXPORT_ROOT%\app\node.exe"
if not defined PATENT_EXPORT_NODE if exist "%~dp0node.exe" set "PATENT_EXPORT_NODE=%~dp0node.exe"
if not defined PATENT_EXPORT_NODE set "PATENT_EXPORT_NODE=node.exe"
"%PATENT_EXPORT_NODE%" -e "const fs=require('node:fs');const file=process.argv.splice(1,1)[0];eval(fs.readFileSync(file,'utf8').split(/\r?\n:node_payload\r?\n/)[1]);" "%~f0" %*
set "PATENT_EXPORT_STATUS=%errorlevel%"
if not "%PATENT_EXPORT_STATUS%"=="0" echo Export failed. Check the error above.
if "%~1"=="" pause
exit /b %PATENT_EXPORT_STATUS%
:node_payload
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { pipeline } = require('node:stream/promises');
const { parseArgs, parseEnv } = require('node:util');

const defaultEnv = 'C:\\Users\\z21500367\\Desktop\\patentPlatform\\app\\.env';
const tables = {
    patent: 'EXISTS (SELECT 1 FROM sample_ids s WHERE s.id = t.id)',
    image_asset: 'EXISTS (SELECT 1 FROM cnipa.patent_image i JOIN sample_ids s ON s.id = i.patent_id WHERE i.asset_id = t.id)',
    patent_applicant: 'EXISTS (SELECT 1 FROM sample_ids s WHERE s.id = t.patent_id)',
    patent_inventor: 'EXISTS (SELECT 1 FROM sample_ids s WHERE s.id = t.patent_id)',
    patent_ipc: 'EXISTS (SELECT 1 FROM sample_ids s WHERE s.id = t.patent_id)',
    patent_image: 'EXISTS (SELECT 1 FROM sample_ids s WHERE s.id = t.patent_id)',
};
const tableNames = Object.keys(tables).map(name => "'" + name + "'").join(', ');

function run(executable, args, { cwd, env = process.env, capture = false } = {}) {
    const result = spawnSync(executable, args, {
        cwd,
        env,
        stdio: ['inherit', capture ? 'pipe' : 'inherit', 'inherit'],
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        windowsHide: true,
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
        throw new Error(path.basename(executable) + ' exited with code ' + result.status + '.');
    }
    return capture ? result.stdout.trim() : undefined;
}

function isFile(file) {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile() === true;
}

function executable(name) {
    return process.platform === 'win32' ? name + '.exe' : name;
}

function probeInstallPath(read) {
    try {
        return read();
    } catch (error) {
        // PATH can include protected WindowsApps aliases and stale directories.
        if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) return undefined;
        throw error;
    }
}

function postgresBin(options, env, appDir) {
    const portable = path.join(appDir, '..', 'runtimes', 'postgresql');
    const pgHome = env.CNIPA_PG_BIN || env.CNIPA_PG_PATH || env.POSTGRESQL_BIN || env.POSTGRES_BIN ||
        env.PG_BIN || env.POSTGRESQL_PATH || env.PG_HOME || process.env.PGBIN || process.env.PG_HOME;
    const expand = value => value.replace(/%([^%]+)%/g, (literal, key) => process.env[key] || literal);
    const candidates = options['pg-bin'] ? [options['pg-bin']] : [
        pgHome, portable, path.join(appDir, 'postgresql'), appDir,
        ...(process.env.PATH || '').split(path.delimiter).filter(Boolean),
    ];
    if (!options['pg-bin']) {
        for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean)) {
            const installRoot = path.join(base, 'PostgreSQL');
            const entries = probeInstallPath(() => fs.readdirSync(installRoot, { withFileTypes: true })) || [];
            const versions = entries
                .filter(entry => entry.isDirectory() && /^\d/.test(entry.name))
                .map(entry => entry.name)
                .sort((left, right) => right.localeCompare(left, 'en', { numeric: true }));
            candidates.push(...versions.map(version => path.join(installRoot, version)));
        }
    }
    for (const candidate of candidates.filter(Boolean)) {
        const resolved = path.resolve(appDir, expand(candidate.replace(/^"(.*)"$/, '$1')));
        const entry = probeInstallPath(() => fs.statSync(resolved));
        if (!entry) continue;
        const dir = entry.isFile() ? path.dirname(resolved) : resolved;
        for (const bin of [dir, path.join(dir, 'bin')]) {
            const usable = probeInstallPath(() =>
                isFile(path.join(bin, executable('psql'))) && isFile(path.join(bin, executable('pg_dump'))));
            if (usable) return bin;
        }
    }
    throw new Error('Cannot find psql and pg_dump together. Use --pg-bin "C:\\Program Files\\PostgreSQL\\17\\bin".');
}

function csvCell(value) {
    return '"' + String(value ?? '').replaceAll('"', '""') + '"';
}

function writeCsv(file, header, rows) {
    const lines = [header, ...rows].map(row => row.map(csvCell).join(','));
    fs.writeFileSync(file, lines.join('\r\n') + '\r\n', 'utf8');
}

function readRows(output, name) {
    return JSON.parse(fs.readFileSync(path.join(output, name), 'utf8'));
}

function pgExport(psql, pgDump, connection, env, output, numbers, { limit, withImages }) {
    const query = [
        'SELECT COALESCE(json_agg(row_to_json(col)), \'[]\'::json) FROM (',
        'SELECT c.relname AS table_name, a.attname AS column_name FROM pg_class c',
        'JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_attribute a ON a.attrelid=c.oid',
        "WHERE n.nspname='cnipa' AND c.relname IN (" + tableNames + ") AND c.relkind IN ('r','p')",
        "AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated='' ORDER BY c.relname,a.attnum) col;",
    ].join(' ');
    const args = [...connection, '-X', '-v', 'ON_ERROR_STOP=1'];
    const columns = JSON.parse(run(psql, [...args, '-At', '-c', query], { cwd: output, env, capture: true }));
    const dataQueries = [];
    const importCommands = ['\\set ON_ERROR_STOP on', 'BEGIN;', "SET DateStyle='ISO, YMD';", "SET IntervalStyle='postgres';"];
    for (const [table, predicate] of Object.entries(tables)) {
        const names = columns.filter(row => row.table_name === table)
            .map(row => '"' + row.column_name.replaceAll('"', '""') + '"');
        if (names.length === 0) throw new Error('Expected table not found: cnipa.' + table);
        const select = names.map(name => 't.' + name).join(', ');
        dataQueries.push('\\copy (SELECT ' + select + ' FROM cnipa.' + table + ' t WHERE ' + predicate +
            ") TO '" + table + ".csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')");
        importCommands.push('\\copy cnipa.' + table + ' (' + names.join(', ') + ") FROM '" +
            table + ".csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')");
    }
    importCommands.push('COMMIT;');
    const hasImage = " AND (NULLIF(p.abstract_fig_key,'') IS NOT NULL OR EXISTS (" +
        "SELECT 1 FROM cnipa.patent_image i LEFT JOIN cnipa.image_asset a ON a.id=i.asset_id " +
        "WHERE i.patent_id=p.id AND NULLIF(COALESCE(NULLIF(a.oss_key,''),i.oss_key),'') IS NOT NULL))";
    const imageFilter = withImages ? hasImage : '';
    const requestedMatches = 'SELECT 1 FROM cnipa.patent p WHERE p.doc_number=d.doc_number' + imageFilter;
    const selection = numbers.length ? [
        'CREATE TEMP TABLE requested_docs (doc_number text);',
        "\\copy requested_docs (doc_number) FROM 'requested-doc-numbers.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')",
        'CREATE TEMP TABLE sample_ids AS SELECT p.id FROM cnipa.patent p WHERE EXISTS (SELECT 1 FROM requested_docs d WHERE d.doc_number=p.doc_number)' + imageFilter + ';',
        '\\copy (SELECT d.doc_number FROM requested_docs d WHERE NOT EXISTS (' + requestedMatches +
            ") ORDER BY d.doc_number) TO 'unmatched-doc-numbers.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')",
    ] : ['CREATE TEMP TABLE sample_ids AS SELECT p.id FROM cnipa.patent p WHERE true' + imageFilter + ' ORDER BY p.id LIMIT ' + limit + ';'];
    if (numbers.length) {
        writeCsv(path.join(output, 'requested-doc-numbers.csv'), ['doc_number'], numbers.map(value => [value]));
    }
    const sql = [
        '\\set ON_ERROR_STOP on', 'BEGIN ISOLATION LEVEL REPEATABLE READ;',
        "SET DateStyle='ISO, YMD';", "SET IntervalStyle='postgres';", ...selection,
        "DO $$ DECLARE total integer; BEGIN SELECT count(*) INTO total FROM sample_ids; IF total NOT BETWEEN 1 AND 500 THEN RAISE EXCEPTION 'Matched % patents. Select 1 to 500 patents.', total; END IF; END $$;",
        'CREATE UNIQUE INDEX ON sample_ids (id);', 'ANALYZE sample_ids;',
        "\\copy (SELECT p.id, p.doc_number FROM cnipa.patent p JOIN sample_ids s ON s.id=p.id ORDER BY p.doc_number,p.id) TO 'sample-ids.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')",
        ...dataQueries,
        'CREATE TEMP VIEW sample_image_keys AS WITH linked AS (',
        "SELECT i.patent_id, COALESCE(NULLIF(a.oss_key,''),i.oss_key) AS object_key, COALESCE(a.content_type,i.content_type) AS content_type",
        'FROM cnipa.patent_image i JOIN sample_ids s ON s.id=i.patent_id LEFT JOIN cnipa.image_asset a ON a.id=i.asset_id',
        '), image_keys AS (SELECT object_key,content_type FROM linked UNION ALL',
        'SELECT p.abstract_fig_key,NULL::text FROM cnipa.patent p JOIN sample_ids s ON s.id=p.id',
        "WHERE NOT EXISTS (SELECT 1 FROM linked i WHERE i.patent_id=p.id AND NULLIF(i.object_key,'') IS NOT NULL))",
        "SELECT object_key,min(NULLIF(content_type,'')) AS content_type FROM image_keys WHERE NULLIF(object_key,'') IS NOT NULL GROUP BY object_key;",
        "\\copy (SELECT object_key,content_type FROM sample_image_keys ORDER BY object_key) TO 'image-keys.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')",
        "\\copy (SELECT c.conrelid::regclass AS table_name,c.confrelid::regclass AS referenced_table,c.conname AS constraint_name FROM pg_constraint c JOIN pg_class src ON src.oid=c.conrelid JOIN pg_namespace sn ON sn.oid=src.relnamespace JOIN pg_class dst ON dst.oid=c.confrelid JOIN pg_namespace dn ON dn.oid=dst.relnamespace WHERE c.contype='f' AND sn.nspname='cnipa' AND src.relname IN (" + tableNames + ") AND NOT (dn.nspname='cnipa' AND dst.relname IN (" + tableNames + ")) ORDER BY 1,2,3) TO 'external-foreign-keys.csv' WITH (FORMAT csv, HEADER true, ENCODING 'UTF8')",
        // Unaligned output preserves JSON without COPY text escaping embedded backslashes.
        '\\pset tuples_only on', '\\pset format unaligned', '\\o image-keys.json',
        "SELECT COALESCE(json_agg(row_to_json(i)), '[]'::json) FROM (SELECT object_key,content_type FROM sample_image_keys ORDER BY object_key) i;",
        '\\o counts.json',
        'SELECT json_build_object(\'patents\', (SELECT count(*) FROM sample_ids),',
        "'unmatchedDocNumbers', " + (numbers.length ? '(SELECT count(*) FROM requested_docs d WHERE NOT EXISTS (' + requestedMatches + '))' : '0') + ',',
        "'imageKeys', (SELECT count(*) FROM sample_image_keys));",
        '\\o', '\\pset tuples_only off', '\\pset format aligned', 'COMMIT;',
    ];
    const workSql = path.join(output, '.export-data.sql');
    fs.writeFileSync(workSql, sql.join('\n') + '\n', 'utf8');
    try {
        run(psql, [...args, '-f', workSql], { cwd: output, env });
    } finally {
        fs.unlinkSync(workSql);
    }
    run(pgDump, [...connection, '--schema=cnipa', '--schema-only', '--format=custom',
        '--no-owner', '--no-privileges', '--file=cnipa-schema.dump'], { cwd: output, env });
    fs.writeFileSync(path.join(output, 'import-data.sql'), importCommands.join('\n') + '\n', 'utf8');
}

function optionalAppDependency(appRequire, name) {
    try {
        appRequire.resolve(name);
    } catch (error) {
        if (error.code === 'MODULE_NOT_FOUND') return undefined;
        throw error;
    }
    return appRequire(name);
}

function readIpcWithCli(options, url, key, output) {
    const db = url.pathname.slice(1) || '0';
    if (!/^\d+$/.test(db)) throw new Error('REDIS_URL has an invalid database number.');
    const args = ['-h', url.hostname.replace(/^\[|\]$/g, ''), '-p', url.port || '6379', '-n', db];
    if (url.username) args.push('--user', decodeURIComponent(url.username));
    if (url.protocol === 'rediss:') args.push('--tls');
    const env = url.password ? { ...process.env, REDISCLI_AUTH: decodeURIComponent(url.password) } : process.env;
    const json = run(options['redis-cli'] || executable('redis-cli'),
        [...args, '-e', '-2', '--json', 'HGETALL', key], { cwd: output, env, capture: true });
    const entries = JSON.parse(json);
    if (!Array.isArray(entries) || entries.length % 2 !== 0) throw new Error('Expected a Redis Hash as RESP2 JSON.');
    return entries;
}

async function exportIpc(options, config, output, appRequire) {
    if (!config.REDIS_URL) throw new Error('REDIS_URL is required in .env for --ipc.');
    const url = new URL(config.REDIS_URL);
    if (!['redis:', 'rediss:'].includes(url.protocol)) throw new Error('REDIS_URL must use redis:// or rediss://.');
    const key = config.IPC_REDIS_KEY || 'classifications:ipc';
    const redisModule = options['redis-cli'] ? undefined : optionalAppDependency(appRequire, 'ioredis');
    let entries;
    if (redisModule) {
        const redis = new redisModule.Redis(config.REDIS_URL, {
            lazyConnect: true, connectTimeout: 8000, commandTimeout: 30000,
            maxRetriesPerRequest: 0, retryStrategy: () => null,
        });
        redis.on('error', () => {});
        try {
            await redis.connect();
            entries = Object.entries(await redis.hgetall(key)).flat();
        } finally {
            redis.disconnect();
        }
    } else {
        entries = readIpcWithCli(options, url, key, output);
    }
    if (!entries.length) throw new Error('The Redis IPC dictionary is empty. Check REDIS_URL and IPC_REDIS_KEY.');
    fs.writeFileSync(path.join(output, 'ipc-dictionary.json'), JSON.stringify(entries) + '\n', 'utf8');
    return entries.length / 2;
}

async function diagnoseMinio(client, sdk, { bucket, endpoint, sourceKeys, output, allowFallback }) {
    const report = {
        endpoint: new URL(endpoint).origin,
        configuredBucket: bucket,
        expectedKeyExamples: sourceKeys.slice(0, 6),
        configuredBucketKeyExamples: [],
        alternateBuckets: [],
    };
    const send = command => client.send(command, { abortSignal: AbortSignal.timeout(8000) });
    const errorCode = error => error?.Code || error?.name || 'UnknownError';
    try {
        const result = await send(new sdk.ListObjectsV2Command({ Bucket: bucket, MaxKeys: 6 }));
        report.configuredBucketKeyExamples = (result.Contents || []).map(item => item.Key);
        report.configuredBucketIsEmpty = report.configuredBucketKeyExamples.length === 0;
    } catch (error) {
        report.listObjectsError = errorCode(error);
    }
    let names = [];
    try {
        const result = await send(new sdk.ListBucketsCommand({}));
        names = (result.Buckets || []).map(item => item.Name).filter(name => name && name !== bucket);
    } catch (error) {
        report.listBucketsError = errorCode(error);
    }
    const stride = Math.max(1, Math.ceil(sourceKeys.length / 6));
    const probeKeys = sourceKeys.filter((_, index) => index % stride === 0);
    report.probedKeys = probeKeys;
    for (const name of names) {
        const checks = await Promise.all(probeKeys.map(async key => {
            try {
                await send(new sdk.HeadObjectCommand({ Bucket: name, Key: key }));
                return { key };
            } catch (error) {
                if (error?.$metadata?.httpStatusCode === 404 || errorCode(error) === 'NoSuchKey') return {};
                return { error: errorCode(error) };
            }
        }));
        report.alternateBuckets.push({
            name,
            matchedKeys: checks.flatMap(check => check.key ? [check.key] : []),
            errors: [...new Set(checks.flatMap(check => check.error ? [check.error] : []))],
        });
    }
    const matching = report.alternateBuckets.filter(item => item.matchedKeys.length > 0);
    if (allowFallback && matching.length === 1 && matching[0].matchedKeys.length >= Math.min(2, probeKeys.length)) {
        report.selectedAlternateBucket = matching[0].name;
    }
    fs.writeFileSync(path.join(output, 'minio-diagnostics.json'), JSON.stringify(report, null, 2) + '\n', 'utf8');
    return report.selectedAlternateBucket;
}

async function exportImages(options, config, output, keys, appRequire) {
    const alias = options['minio-alias'];
    if ((!options.minio && !alias) || keys.length === 0) return { downloaded: 0, missing: 0 };
    let bucket = options['minio-bucket'] || config.MINIO_BUCKET_NAME || 'patent-images';
    if ((alias && !/^[A-Za-z0-9_-]+$/.test(alias)) || !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) {
        throw new Error('Invalid mc alias or MinIO bucket.');
    }
    const add = (options['minio-prefix'] || '').replace(/\/+$/, '');
    const remove = options['minio-strip-prefix'] || '';
    const sources = keys.map(({object_key}) => {
        const stripped = remove && object_key.startsWith(remove) ? object_key.slice(remove.length) : object_key;
        if (!stripped) throw new Error('MinIO source key is empty after removing its prefix.');
        return add ? add + '/' + stripped.replace(/^\/+/, '') : stripped;
    });
    let sdk;
    let client;
    if (!alias) {
        sdk = optionalAppDependency(appRequire, '@aws-sdk/client-s3');
        if (!sdk) throw new Error('Cannot load the app S3 client. Use --minio-alias with an existing mc alias.');
        for (const key of ['MINIO_ENDPOINT', 'MINIO_ACCESS_KEY', 'MINIO_SECRET_KEY']) {
            if (!config[key]) throw new Error('Missing ' + key + ' in .env for --minio.');
        }
        client = new sdk.S3Client({
            endpoint: config.MINIO_ENDPOINT, region: config.MINIO_REGION || 'us-east-1',
            forcePathStyle: true, maxAttempts: 2,
            credentials: { accessKeyId: config.MINIO_ACCESS_KEY, secretAccessKey: config.MINIO_SECRET_KEY },
        });
    }
    fs.mkdirSync(path.join(output, 'images'));
    const downloaded = [];
    let missing = [];
    async function downloadBucket() {
        for (const [index, { object_key, content_type }] of keys.entries()) {
            const sourceKey = sources[index];
            const extension = object_key.match(/\.[A-Za-z0-9]{1,8}$/)?.[0] || '.bin';
            const file = 'images/' + String(index + 1).padStart(5, '0') + extension;
            let mime = content_type;
            if (client) {
                const signal = AbortSignal.timeout(120000);
                let object;
                try {
                    object = await client.send(new sdk.GetObjectCommand({ Bucket: bucket, Key: sourceKey }), { abortSignal: signal });
                } catch (error) {
                    if (error?.name !== 'NoSuchKey' && error?.Code !== 'NoSuchKey') throw error;
                    missing.push([object_key, 'NoSuchKey', sourceKey]);
                    continue;
                }
                if (!object.Body) throw new Error('MinIO returned no data for object ' + object_key);
                mime = object.ContentType || mime;
                await pipeline(object.Body, fs.createWriteStream(path.join(output, file), { flags: 'wx' }), { signal });
            } else {
                run(options.mc || executable('mc'), ['--quiet', 'cp', [alias, bucket, sourceKey].join('/'), file], { cwd: output });
            }
            downloaded.push([file, object_key, mime]);
        }
    }
    try {
        await downloadBucket();
        if (client && downloaded.length === 0 && missing.length > 0) {
            const alternate = await diagnoseMinio(client, sdk, {
                bucket, endpoint: config.MINIO_ENDPOINT, sourceKeys: sources,
                output, allowFallback: !options['minio-bucket'],
            });
            if (alternate) {
                console.log('MinIO: exact matching keys found in bucket ' + alternate + '. Downloading from that bucket.');
                bucket = alternate;
                missing = [];
                await downloadBucket();
            }
        }
    } finally {
        client?.destroy();
    }
    writeCsv(path.join(output, 'image-files.csv'), ['file', 'object_key', 'content_type'], downloaded);
    if (missing.length) {
        writeCsv(path.join(output, 'missing-image-keys.csv'), ['object_key', 'reason', 'source_object_key'], missing);
        console.warn('MinIO: ' + downloaded.length + ' of ' + keys.length + ' objects downloaded from bucket ' +
            bucket + '. Missing objects are listed in missing-image-keys.csv.');
        if (!downloaded.length) console.warn('No matching objects were found. See minio-diagnostics.json for source bucket and key checks.');
    }
    return { downloaded: downloaded.length, missing: missing.length, bucket };
}

async function main() {
    const { values: options } = parseArgs({ args: process.argv.slice(1), options: {
        env: { type: 'string' }, 'pg-bin': { type: 'string' }, out: { type: 'string' },
        limit: { type: 'string', default: '150' }, numbers: { type: 'string' },
        ipc: { type: 'boolean' }, 'redis-cli': { type: 'string' },
        'with-images': { type: 'boolean' }, minio: { type: 'boolean' },
        'minio-alias': { type: 'string' }, mc: { type: 'string' },
        'minio-bucket': { type: 'string' }, 'minio-prefix': { type: 'string' },
        'minio-strip-prefix': { type: 'string' },
        knowledge: { type: 'string', multiple: true }, help: { type: 'boolean' },
    }});
    if (options.help) {
        console.log('export-windows-patent-sample.cmd [--limit 150 | --numbers doc-numbers.txt] [--with-images] [--ipc] [--minio | --minio-alias oldminio] [--knowledge file] [--env file] [--pg-bin dir] [--out dir]');
        console.log('MinIO source overrides: [--minio-bucket bucket] [--minio-prefix prefix] [--minio-strip-prefix prefix]');
        return;
    }
    if (!parseEnv) throw new Error('Node.js 20.12 or newer is required.');
    const envFile = path.resolve(options.env || defaultEnv);
    const appDir = path.dirname(envFile);
    const appRequire = createRequire(path.join(appDir, 'package.json'));
    const config = parseEnv(fs.readFileSync(envFile, 'utf8').replace(/^\uFEFF/, ''));
    for (const key of ['CNIPA_PG_HOST', 'CNIPA_PG_USER', 'CNIPA_PG_DB']) {
        if (!config[key]) throw new Error('Missing ' + key + ' in ' + envFile);
    }
    const port = config.CNIPA_PG_PORT || '5432';
    if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
        throw new Error('CNIPA_PG_PORT must be a valid port.');
    }
    const connection = ['-h', config.CNIPA_PG_HOST, '-p', port, '-U', config.CNIPA_PG_USER, '-d', config.CNIPA_PG_DB];
    const env = { ...process.env, PGCLIENTENCODING: 'UTF8' };
    if (Object.hasOwn(config, 'CNIPA_PG_PASSWORD')) env.PGPASSWORD = config.CNIPA_PG_PASSWORD;
    const bin = postgresBin(options, config, appDir);
    const limit = Number(options.limit);
    if (!/^\d+$/.test(options.limit) || limit < 1 || limit > 500) throw new Error('--limit must be between 1 and 500.');
    const numbers = options.numbers ? [...new Set(fs.readFileSync(options.numbers, 'utf8').split(/\r?\n/)
        .map(line => line.trim()).filter(line => line && !line.startsWith('#')))] : [];
    if (options.numbers && (numbers.length < 1 || numbers.length > 500)) {
        throw new Error('--numbers must contain 1 to 500 publication numbers, one per line.');
    }
    const knowledge = (options.knowledge || []).map(file => path.resolve(file));
    for (const file of knowledge) if (!isFile(file)) throw new Error('Knowledge file not found: ' + file);
    const timestamp = new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
    const output = path.resolve(options.out || path.join(appDir, '..', 'patent-sample-' + timestamp));
    fs.mkdirSync(output);
    console.log('Reading CNIPA PostgreSQL settings from ' + envFile);
    console.log('Using PostgreSQL binaries in ' + bin);
    pgExport(path.join(bin, executable('psql')), path.join(bin, executable('pg_dump')),
        connection, env, output, numbers, { limit, withImages: options['with-images'] });
    const summary = readRows(output, 'counts.json');
    fs.unlinkSync(path.join(output, 'counts.json'));
    if (summary.unmatchedDocNumbers) console.warn('Some requested numbers did not match the selection. See unmatched-doc-numbers.csv.');
    summary.ipcFields = options.ipc ? await exportIpc(options, config, output, appRequire) : null;
    const images = await exportImages(options, config, output, readRows(output, 'image-keys.json'), appRequire);
    summary.imagesDownloaded = images.downloaded;
    summary.imagesMissing = images.missing;
    if (images.bucket) summary.imagesSourceBucket = images.bucket;
    if (knowledge.length) fs.mkdirSync(path.join(output, 'knowledge'));
    for (const [index, file] of knowledge.entries()) {
        const name = String(index + 1).padStart(3, '0') + '-' + path.basename(file);
        fs.copyFileSync(file, path.join(output, 'knowledge', name));
    }
    summary.knowledgeFiles = knowledge.length;
    fs.writeFileSync(path.join(output, 'export-summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
    console.log('Exported ' + summary.patents + ' patents to ' + output);
}

main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});
