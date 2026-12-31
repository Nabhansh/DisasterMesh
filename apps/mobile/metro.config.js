const { getDefaultConfig } = require('expo/metro-config');

/**
 * Metro configuration for DisasterMesh mobile (Expo SDK 52).
 *
 * Extends Expo's default Metro config, which keeps the default Expo
 * transformer (babel-transformer loading babel.config.js with
 * babel-preset-expo). The previous config used @react-native/metro-config,
 * which is not the recommended config for an Expo SDK 52 project and does
 * not set up Expo's resolver/source-ext/transformer defaults.
 */
const config = getDefaultConfig(__dirname);

module.exports = config;
