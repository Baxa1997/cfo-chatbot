import { existsSync } from "node:fs";

// Not `node --env-file-if-exists`: with --watch, Node crashes if the file is missing.
if (existsSync(".env")) process.loadEnvFile(".env");
