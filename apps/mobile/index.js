/**
 * DisasterMesh mobile entry point (Phase 3).
 * Registers the React Native application root.
 */

import { AppRegistry } from 'react-native';
import App from './App';
import { name as appName } from './app.json';

AppRegistry.registerComponent(appName, () => App);
