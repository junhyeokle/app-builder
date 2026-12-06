// @app-builder-platform-file - web stand-in for expo-file-system (see common.js).
// File / Directory / Paths can be created and read (uri, name, exists: false)
// without throwing; any read or write throws (sync) or rejects (async).
const { throwWith, rejectWith, stubModule } = require('./common');

const join = (parts) =>
  parts
    .map((p) => (p && typeof p === 'object' ? p.uri : String(p ?? '')))
    .filter(Boolean)
    .join('/')
    .replace(/([^:]\/)\/+/g, '$1');

class Directory {
  constructor(...uris) {
    this.uri = join(uris) || 'unavailable://';
    if (!this.uri.endsWith('/')) this.uri += '/';
  }
  get name() { return this.uri.replace(/\/$/, '').split('/').pop() || ''; }
  get exists() { return false; }
  get size() { return null; }
  get parentDirectory() { return new Directory(this.uri.replace(/[^/]+\/$/, '')); }
  info() { return { exists: false, uri: this.uri }; }
  create() { throwWith('Directory.create')(); }
  createFile() { throwWith('Directory.createFile')(); }
  createDirectory() { throwWith('Directory.createDirectory')(); }
  delete() { throwWith('Directory.delete')(); }
  copy() { throwWith('Directory.copy')(); }
  move() { throwWith('Directory.move')(); }
  rename() { throwWith('Directory.rename')(); }
  list() { return []; }
  listAsRecords() { return []; }
  static pickDirectoryAsync() { return rejectWith('Directory.pickDirectoryAsync')(); }
}

class File {
  constructor(...uris) {
    this.uri = join(uris) || 'unavailable://file';
  }
  get name() { return this.uri.split('/').pop() || ''; }
  get extension() { const m = /\.[^./]+$/.exec(this.name); return m ? m[0] : ''; }
  get exists() { return false; }
  get size() { return 0; }
  get md5() { return null; }
  get type() { return ''; }
  get modificationTime() { return null; }
  get creationTime() { return null; }
  get contentUri() { return this.uri; }
  get parentDirectory() { return new Directory(this.uri.replace(/[^/]+$/, '')); }
  info() { return { exists: false, uri: this.uri }; }
  create() { throwWith('File.create')(); }
  write() { throwWith('File.write')(); }
  delete() { throwWith('File.delete')(); }
  copy() { throwWith('File.copy')(); }
  move() { throwWith('File.move')(); }
  rename() { throwWith('File.rename')(); }
  open() { throwWith('File.open')(); }
  textSync() { throwWith('File.textSync')(); }
  base64Sync() { throwWith('File.base64Sync')(); }
  bytesSync() { throwWith('File.bytesSync')(); }
  text() { return rejectWith('File.text')(); }
  base64() { return rejectWith('File.base64')(); }
  bytes() { return rejectWith('File.bytes')(); }
  readableStream() { throwWith('File.readableStream')(); }
  writableStream() { throwWith('File.writableStream')(); }
  static downloadFileAsync() { return rejectWith('File.downloadFileAsync')(); }
  static pickFileAsync() { return rejectWith('File.pickFileAsync')(); }
}

class Paths {
  static get cache() { return new Directory('unavailable://cache/'); }
  static get document() { return new Directory('unavailable://document/'); }
  static get bundle() { return new Directory('unavailable://bundle/'); }
  static get appleSharedContainers() { return {}; }
  static get totalDiskSpace() { return 0; }
  static get availableDiskSpace() { return 0; }
  static info() { return { exists: false, isDirectory: null }; }
  static join(...parts) { return join(parts); }
  static basename(p) { return String(p).replace(/\/$/, '').split('/').pop(); }
  static dirname(p) { return String(p).replace(/\/?[^/]*\/?$/, ''); }
  static extname(p) { const m = /\.[^./]+$/.exec(String(p)); return m ? m[0] : ''; }
  static isAbsolute(p) { return String(p).startsWith('/') || /^[a-z]+:\/\//.test(String(p)); }
  static normalize(p) { return String(p); }
  static relative(a, b) { return String(b); }
  static parse(p) { return { root: '', dir: Paths.dirname(p), base: Paths.basename(p), ext: Paths.extname(p), name: Paths.basename(p).replace(/\.[^.]+$/, '') }; }
}

module.exports = stubModule('expo-file-system', {
  File,
  Directory,
  Paths,
  EncodingType: { UTF8: 'utf8', Base64: 'base64' },
  FileMode: { ReadOnly: 'readOnly', WriteOnly: 'writeOnly', ReadWrite: 'readWrite', Append: 'append', Truncate: 'truncate' },
  UploadType: { BINARY_CONTENT: 0, MULTIPART: 1 },
});
