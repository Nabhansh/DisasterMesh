const path = require('path');
const { getDefaultConfig, mergeConfig } = require('@react-native/metro-config');

/**
 * Metro configuration for DisasterMesh mobile (React Native New Architecture)
 */
const config = mergeConfig(
  getDefaultConfig(__dirname),
  {
    transformer: {
      babelTransformerPath: require.resolve('metro-react-native-babel-preset'),
    },
  }
);

module.exports = config;
