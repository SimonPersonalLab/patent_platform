const fs = require("node:fs");
const path = require("node:path");
const { installPortableResolution } = require("./resolve-links.cjs");

const mapping = JSON.parse(fs.readFileSync(path.join(__dirname, "portable-links.json"), "utf8"));
installPortableResolution(__dirname, mapping.aliases, mapping.optionalPackages);
require("./server.js");
