#!/usr/bin/env node
// Regenerates lib/networks.json, the network list shipped with the package
// for when chains.hyperquery.xyz can't be reached. Run before a release:
//   npm run update-networks

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { networksFromChains } from "../lib/config.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const res = await fetch("https://chains.hyperquery.xyz/active_chains");
if (!res.ok) throw new Error(`active_chains responded ${res.status}`);
const networks = networksFromChains(await res.json());
const sorted = Object.fromEntries(
  Object.entries(networks).sort(([a], [b]) => a.localeCompare(b))
);

fs.writeFileSync(
  path.join(root, "lib", "networks.json"),
  JSON.stringify(sorted, null, 2) + "\n"
);
console.log(
  `${Object.keys(sorted).length} networks written to lib/networks.json`
);
