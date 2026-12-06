// @app-builder-platform-file - web stand-ins for phone-only packages; do not edit.
//
// The preview is a web page, and some phone packages throw on the web as soon
// as they are imported or touched (expo-media-library, expo-file-system) or
// when first called (expo-notifications, expo-local-authentication,
// expo-sensors' addListener). metro.config.js resolves these packages to the
// files in this folder for the web build only, and only for the app's own
// code (a library's internal import still gets the real package). Each stand-in:
// - imports cleanly and never throws when a property is read;
// - returns "not available" when called: permission requests resolve to a
//   denied result, availability checks resolve to false, everything else
//   rejects (async) or throws (sync) an UnavailableError whose message is the
//   Korean in-app text;
// - answers any export it does not know with a function that rejects, so a
//   name missing here still cannot crash the preview on access.
const MESSAGE = '이 기능은 설치한 앱에서 동작해요';

class UnavailableError extends Error {
  constructor(what) {
    super(MESSAGE);
    this.name = 'UnavailableError';
    this.code = 'ERR_UNAVAILABLE_IN_PREVIEW';
    this.feature = what;
  }
}

const rejectWith = (what) => () => Promise.reject(new UnavailableError(what));
const throwWith = (what) => () => {
  throw new UnavailableError(what);
};
const resolveWith = (value) => () => Promise.resolve(typeof value === 'function' ? value() : value);
const noSubscription = () => ({ remove() {} });

// The PermissionResponse shape every Expo permission call resolves to.
const denied = () => ({ status: 'denied', granted: false, canAskAgain: false, expires: 'never' });

function stubModule(pkg, exportsObject) {
  const target = { __esModule: true, ...exportsObject };
  const proxy = new Proxy(target, {
    get(t, key) {
      if (typeof key === 'symbol' || key in t) return t[key];
      if (key === 'then') return undefined; // never look like a promise
      return rejectWith(`${pkg}.${key}`);
    },
  });
  if (!('default' in target)) target.default = proxy;
  return proxy;
}

module.exports = { MESSAGE, UnavailableError, rejectWith, throwWith, resolveWith, noSubscription, denied, stubModule };
