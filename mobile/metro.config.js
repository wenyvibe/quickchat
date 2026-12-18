const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// The desktop and mobile apps have separate package roots, without npm workspaces.
config.watchFolders.push(path.resolve(__dirname, '../shared'));

module.exports = config;
