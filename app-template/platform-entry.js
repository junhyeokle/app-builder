// @app-builder-platform-file - the app's entry point; the platform restores
// this file, do not edit. package.json "main" points here instead of
// expo-router/entry so the platform, not the generated code, owns the root:
// - a root error boundary: a screen that throws while loading or rendering
//   shows a plain Korean message instead of a blank page (web preview and
//   installed app alike);
// - on the web, the first such error (or an uncaught one) is recorded on
//   <html data-app-builder-error="..."> so the build's load check can read
//   it and hand it to auto-repair.
import '@expo/metro-runtime';
import React from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { App } from 'expo-router/build/qualified-entry';
import { renderRootComponent } from 'expo-router/build/renderRootComponent';
// Platform start-up code the app needs (see metro.config.js): on the phone,
// the reminders helper when the app uses reminders; otherwise nothing.
import 'app-builder/app-start';

function record(message) {
  if (typeof document === 'undefined' || !document.documentElement) return;
  if (!document.documentElement.hasAttribute('data-app-builder-error')) {
    document.documentElement.setAttribute('data-app-builder-error', String(message).slice(0, 2000));
  }
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('error', (event) => record(event.error?.stack || event.message || 'unknown error'));
}

class PlatformErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  // The app's root has mounted (the first route rendered, or this boundary's
  // message did): the load check waits for this mark.
  componentDidMount() {
    if (typeof document !== 'undefined' && document.documentElement) {
      document.documentElement.setAttribute('data-app-builder-ready', '1');
    }
  }

  componentDidCatch(error) {
    record(error?.stack || String(error));
  }

  // Web: reload the app at its first screen. (expo-router keeps its
  // navigation state across a remount, so remounting would reopen the same
  // broken screen.) On the phone the message asks to reopen the app.
  goHome() {
    window.location.assign(`${process.env.EXPO_BASE_URL || ''}/`);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const web = Platform.OS === 'web' && typeof window !== 'undefined';
    return React.createElement(
      View,
      { style: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24, backgroundColor: '#fff' } },
      React.createElement(Text, { style: { fontSize: 17, fontWeight: '600', color: '#222', marginBottom: 8, textAlign: 'center' } }, '화면을 여는 중에 문제가 생겼어요'),
      React.createElement(Text, { style: { fontSize: 14, color: '#555', textAlign: 'center', marginBottom: 20 } }, web ? '잠시 후 다시 시도해 주세요.' : '다시 시도해도 계속되면 앱을 껐다가 다시 열어 주세요.'),
      React.createElement(
        Pressable,
        { onPress: () => this.setState({ error: null }), style: { paddingVertical: 10, paddingHorizontal: 20, borderRadius: 8, backgroundColor: '#208AEF', marginBottom: 10 } },
        React.createElement(Text, { style: { color: '#fff', fontSize: 15 } }, '다시 시도')
      ),
      web
        ? React.createElement(
            Pressable,
            { onPress: () => this.goHome(), style: { paddingVertical: 10, paddingHorizontal: 20 } },
            React.createElement(Text, { style: { color: '#208AEF', fontSize: 15 } }, '처음 화면으로')
          )
        : null
    );
  }
}

function Root() {
  return React.createElement(PlatformErrorBoundary, null, React.createElement(App));
}

renderRootComponent(Root);
