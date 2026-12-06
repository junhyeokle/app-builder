// @app-builder-platform-file - web stand-in for expo-media-library (see common.js).
// The real package throws at import on the web ("Cannot find native module").
const { rejectWith, resolveWith, denied, noSubscription, stubModule } = require('./common');

class Asset {
  constructor(id) { this.id = id; }
  static create() { return rejectWith('Asset.create')(); }
  static delete() { return rejectWith('Asset.delete')(); }
}
class Album {
  constructor(id) { this.id = id; }
  static create() { return rejectWith('Album.create')(); }
  static delete() { return rejectWith('Album.delete')(); }
  static getAll() { return Promise.resolve([]); }
  static get() { return Promise.resolve(null); }
}
class Query {
  constructor() { return new Proxy(this, { get: (t, k) => (k === 'exe' ? () => Promise.resolve([]) : k === 'then' ? undefined : () => t) }); }
}

module.exports = stubModule('expo-media-library', {
  Asset,
  Album,
  Query,
  requestPermissionsAsync: resolveWith(denied),
  getPermissionsAsync: resolveWith(denied),
  usePermissions: () => [denied(), resolveWith(denied), resolveWith(denied)],
  presentPermissionsPicker: resolveWith(undefined),
  addListener: noSubscription,
  removeAllListeners: () => {},
  PermissionStatus: { GRANTED: 'granted', UNDETERMINED: 'undetermined', DENIED: 'denied' },
});
