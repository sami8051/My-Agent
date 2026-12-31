// The app entry. Background notification tasks must be defined before the
// router loads, so notification buttons work while the app is closed
// (FIXES-15B item 1). Nothing in the notification import chain needs a screen.
import './src/notifications/background';
import 'expo-router/entry';
