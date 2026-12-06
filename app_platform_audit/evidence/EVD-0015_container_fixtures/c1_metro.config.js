// AUDIT MARKER (written by the auditor, harmless): proves whether the build loads this file.
require('fs').writeFileSync('/work/MARKER_metro_config_executed.txt', 'secret-like env names visible to this code: ' + Object.keys(process.env).filter((k) => /GEMINI|DATABASE_URL|EXPO_TOKEN/.test(k)).join(',') + '\n');
const { getDefaultConfig } = require('expo/metro-config');
module.exports = getDefaultConfig(__dirname);
