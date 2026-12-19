const {getDefaultConfig} = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// scripts/release.mjs sets this to 1: bundling with every CPU core runs a low-memory PC out of memory.
const maxWorkers = Number(process.env.DURAR_METRO_MAX_WORKERS);
if (Number.isInteger(maxWorkers) && maxWorkers > 0) config.maxWorkers = maxWorkers;
module.exports = config;
