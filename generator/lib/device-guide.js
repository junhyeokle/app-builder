// The "connect your device" guide for one app: an ESP32 (Arduino) sketch and
// a curl one-liner that push a value to the platform's device RPC, filled in
// with this app's address, public key and device key.
//
// The caller resolves the values (apps API URL, anon key, device key) and
// passes them in; this module never reads the environment and never logs.
// The output DOES contain the device key - it is shown to the app's owner
// once, right after provisioning or rotation, exactly as the design says.
//
// Certificates: the sketch uses WiFiClientSecure::setInsecure() - the
// connection is encrypted, but the server's identity is not verified. No root
// CA is embedded because none could be verified for the apps project from
// here (inventing one would make every connection fail, and pinning the
// current one breaks at its next rotation). The comment in the sketch says
// so and tells the user how to add verification (setCACert). Flagged in the
// generator report as an open security decision.
const { examplePayload, validateContract } = require('./device-feed');

const RPC_PATH = '/rest/v1/rpc/app_builder_device_push';

// What the push RPC accepts, for the platform screen next to the sketch / curl
// (the sketch carries the same rules in English comments).
const PAYLOAD_RULES_KO = [
  '한 번에 JSON 객체 하나, 2048바이트 이하로 보내요.',
  '숫자는 -1,000,000,000,000,000 ~ 1,000,000,000,000,000(1e15) 안이어야 하고, 0이 아니면 0.000000000000001(1e-15)보다 작으면 안 돼요. 밀리초 시각은 괜찮아요.',
  '일련번호처럼 15자리가 넘는 번호는 글자로 보내요. 예: "id":"123456789012345678"',
  '1초에 4번까지 보낼 수 있어요. 더 많이 보내면 거절돼요.',
];

// A C string literal (double quotes), for values we put into the sketch. Every
// control character is escaped (a raw CR or tab inside a literal breaks the
// build); hex escapes are closed with "" so a following hex digit is not eaten.
function cString(value) {
  const body = String(value).replace(/[\\"\u0000-\u001f\u007f]/g, (ch) => {
    if (ch === '\\') return '\\\\';
    if (ch === '"') return '\\"';
    if (ch === '\n') return '\\n';
    if (ch === '\r') return '\\r';
    if (ch === '\t') return '\\t';
    return `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}""`;
  });
  return `"${body}"`;
}

// Text for a // comment: one line, no backslash (a trailing one would continue
// the comment onto the next line and comment out code), no control characters.
function commentText(value, max = 120) {
  return String(value).replace(/[\\\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

/** Heartbeat for an app that warns after staleSeconds: at most a third of it, at most 5 s. */
function heartbeatFor(staleSeconds) {
  return Math.min(5000, Math.floor((staleSeconds * 1000) / 3));
}

/**
 * How old a queued change may be when it is sent (the newest one excepted):
 * the server stamps a value with its ARRIVAL time, so an older change would
 * be shown as happening now. At most 5 s, never more than the staleness limit.
 */
function maxQueueAgeFor(staleSeconds) {
  return Math.min(5000, staleSeconds * 1000);
}

// A POSIX shell single-quoted word.
function shQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

// One C++ expression appending a field's JSON to `json`, from the example.
function fieldLines(contract) {
  const sample = examplePayload(contract);
  return contract.fields.map((f, i) => {
    const comma = i === 0 ? '' : ',';
    const v = sample[f.name];
    const comment = `// ${f.name}: ${commentText(f.meaning)}`;
    if (f.type === 'string') {
      const values = f.values ? ` (one of: ${commentText(f.values.join(', '), 300)})` : '';
      return `  ${comment}${values}\n  json += ${cString(`${comma}"${f.name}":`)}; json += jsonString(${cString(v)});  // <- replace with your value`;
    }
    if (f.type === 'boolean') return `  ${comment}\n  json += ${cString(`${comma}"${f.name}":`)}; json += (${v ? 'true' : 'false'} ? "true" : "false");  // <- replace with your value`;
    if (f.type === 'integer') return `  ${comment}\n  json += ${cString(`${comma}"${f.name}":`)}; json += jsonInt(${v}LL);  // <- replace with your value (whole number within +-1e15)`;
    if (f.type === 'number') return `  ${comment}\n  json += ${cString(`${comma}"${f.name}":`)}; json += jsonNumber(${v}, 4);  // <- replace with your value (within +-1e15; a failed reading (NaN) is sent as null)`;
    // object / array: a JSON literal the user replaces
    return `  ${comment}\n  json += ${cString(`${comma}"${f.name}":${JSON.stringify(v)}`)};  // <- replace with your JSON`;
  });
}

/**
 * { sketch, curl, payloadExample, pushUrl }.
 *   slug       the app's slug (comment only)
 *   apiUrl     the apps project's API base URL (https://...)
 *   anonKey    the apps project's public (anon / publishable) key
 *   deviceKey  this device's key, in clear
 *   contract   the payload contract (lib/device-feed.js)
 */
function buildDeviceGuide({ slug, apiUrl, anonKey, deviceKey, contract }) {
  for (const [name, value] of Object.entries({ slug, apiUrl, anonKey, deviceKey })) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(`device guide: ${name} is required`);
  }
  if (!/^https:\/\//.test(apiUrl)) throw new Error('device guide: apiUrl must be an https:// URL');
  const { contract: c, errors } = validateContract(contract);
  if (!c) throw new Error(`device guide: invalid contract: ${errors.join('; ')}`);

  const pushUrl = `${apiUrl.replace(/\/+$/, '')}${RPC_PATH}`;
  const staleSeconds = c.staleAfterSeconds;
  const heartbeatMs = heartbeatFor(staleSeconds);
  const maxQueueAgeMs = maxQueueAgeFor(staleSeconds);
  const payload = examplePayload(c);
  const body = JSON.stringify({ p_key: deviceKey, p_payload: payload });

  const sketch = `// Device link for app "${slug}" - sends the device's latest value to the app.
// Board: ESP32 (Arduino core). Libraries: only those built into the core.
//
// YOU MUST FILL IN:
//   1. WIFI_SSID and WIFI_PASSWORD below (your Wi-Fi name and password).
//   2. buildPayload(): replace the example values with your real readings.
//   3. setupSensors(): start your sensors (Wire.begin(), pinMode(), ...).
// Everything else (address, public key, device key) is already filled in.
//
// What the platform accepts (anything else is refused as "invalid_payload"):
//   - one JSON object, at most 2048 bytes;
//   - numbers between -1e15 and 1e15 (1,000,000,000,000,000), and not smaller
//     than 1e-15 in size unless exactly 0. Millisecond timestamps fit. Send
//     longer ids (serial numbers, 64-bit ids) as text: "id":"123456789012345678";
//   - at most 4 values per second (more is refused as "rate_limited").
// Keep DEVICE_KEY secret: anyone who has it can send values as this device.
// If it leaks, issue a new key on the platform and paste it here.
//
// Security note: setInsecure() below encrypts the connection but does NOT
// verify the server's certificate. That means someone who controls your Wi-Fi
// or network could pretend to be the server, read DEVICE_KEY and then send
// values as this device. To verify it, replace setInsecure() with
// secureClient.setCACert(<the root certificate of ${new URL(apiUrl).host}>).
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>

const char* WIFI_SSID = "";      // <- your Wi-Fi name
const char* WIFI_PASSWORD = "";  // <- your Wi-Fi password

const char* PUSH_URL = ${cString(pushUrl)};
const char* PUBLIC_KEY = ${cString(anonKey)};
const char* DEVICE_KEY = ${cString(deviceKey)};

// How values are sent:
// - The readings are taken every SAMPLE_MS in their own task, so sampling
//   goes on while a send or a Wi-Fi reconnect is in progress. A state
//   shorter than SAMPLE_MS can still be missed.
// - Every change is queued and sent in order: a short-lived state (a brief
//   "danger" that is back to "normal" a moment later) is sent too, before
//   the value that follows it.
// - The next send starts at least QUEUE_INTERVAL_MS after the previous one
//   FINISHED (MIN_INTERVAL_MS when only one change is waiting). The platform
//   counts the moment it handles a send, which lies between the start and
//   the end of that send, so two of them are always more than 250 ms apart
//   and never more than 4 fall into one second (the platform's limit).
// - If nothing changes, the value is sent again every HEARTBEAT_MS so the
//   app knows the device is alive (the app warns after ${staleSeconds} s without a
//   value; the heartbeat is at most a third of that).
// - The platform stamps each value with the time it ARRIVED, not the time it
//   was read. So a queued change older than MAX_QUEUE_AGE_MS (after a Wi-Fi
//   or server outage) is dropped instead of being shown as happening now;
//   only the current state is sent after an outage. The trade-off: a brief
//   state during an outage never reaches the app.
// - A value the platform refuses ("invalid_payload", e.g. a number above
//   1e15) is dropped with a message on the serial monitor; the next change
//   is sent as usual. While the current value is refused, no heartbeat is
//   sent, so the app shows "no recent value" instead of an old one.
// - If DEVICE_KEY is refused (wrong or revoked key), the serial monitor says
//   so and the device tries again only every REJECTED_RETRY_MS.
// Every value sent is also delivered to each connected phone, so for a noisy
// reading consider rounding it before sending.
const unsigned long SAMPLE_MS = 100;
const unsigned long MIN_INTERVAL_MS = 1000;
const unsigned long QUEUE_INTERVAL_MS = 300;
const unsigned long HEARTBEAT_MS = ${heartbeatMs};
const unsigned long MAX_QUEUE_AGE_MS = ${maxQueueAgeMs};
const unsigned long HTTP_TIMEOUT_MS = 5000;    // no request waits longer than this
const unsigned long MAX_BACKOFF_MS = 30000;
const unsigned long REJECTED_RETRY_MS = 60000;

WiFiClientSecure secureClient;
HTTPClient http;

// A JSON string literal for a text value.
String jsonString(const String& s) {
  String out = "\\"";
  for (size_t i = 0; i < s.length(); i++) {
    char ch = s[i];
    if (ch == '"' || ch == '\\\\') { out += '\\\\'; out += ch; }
    else if (ch == '\\n') out += "\\\\n";
    else if (ch == '\\r') out += "\\\\r";
    else if (ch == '\\t') out += "\\\\t";
    else if ((uint8_t)ch >= 0x20) out += ch;
  }
  return out + "\\"";
}

// A whole number as JSON text (64-bit, so millisecond timestamps fit).
String jsonInt(long long n) {
  char buf[24];
  snprintf(buf, sizeof(buf), "%lld", n);
  return String(buf);
}

// A number as JSON text; NaN / infinity (e.g. a failed sensor read) become
// null, which JSON allows - "nan" would make the platform refuse the value.
String jsonNumber(double v, unsigned int decimals) {
  if (isnan(v) || isinf(v)) return String("null");
  return String(v, decimals);
}

// The value the app shows. Replace the example values with your readings.
String buildPayload() {
  String json = "{";
${fieldLines(c).join('\n')}
  json += "}";
  return json;
}

// Connects to Wi-Fi, giving up after 15 s (loop() tries again later).
bool ensureWiFi() {
  if (WiFi.status() == WL_CONNECTED) return true;
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  unsigned long start = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - start < 15000) delay(200);
  return WiFi.status() == WL_CONNECTED;
}

// What the platform answered to one send.
enum PushResult { PUSH_OK, PUSH_RETRY, PUSH_REFUSED_VALUE, PUSH_REJECTED_KEY };

// One POST, every wait bounded by HTTP_TIMEOUT_MS (connect, TLS handshake,
// answer). setReuse(true) asks HTTPClient to keep the TLS connection open
// between sends; whether it survives end()/begin() depends on the ESP32 core
// version (not measured), so a send may take about a second if it does not.
PushResult pushValue(const String& payloadJson) {
  String body = String("{\\"p_key\\":\\"") + DEVICE_KEY + "\\",\\"p_payload\\":" + payloadJson + "}";
  if (!http.begin(secureClient, PUSH_URL)) return PUSH_RETRY;
  http.setReuse(true);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", PUBLIC_KEY);
  int status = http.POST(body);
  String response = status > 0 ? http.getString() : String();
  http.end();
  // The RPC answers {"ok": true} (with or without a space) on success.
  if (status == 200 && (response.indexOf("\\"ok\\":true") >= 0 || response.indexOf("\\"ok\\": true") >= 0)) return PUSH_OK;
  Serial.printf("push failed: HTTP %d %s\\n", status, response.c_str());
  if (status == 200 && response.indexOf("\\"invalid_payload\\"") >= 0) return PUSH_REFUSED_VALUE;
  if (status == 200 && response.indexOf("\\"rejected\\"") >= 0) return PUSH_REJECTED_KEY;
  return PUSH_RETRY;  // no connection, a server error, or "rate_limited"
}

// The queue is shared by the sampling task and loop(); both hold this lock
// while they touch it (never during a send, so sampling does not wait).
SemaphoreHandle_t queueMutex;
void queueLock() { xSemaphoreTake(queueMutex, portMAX_DELAY); }
void queueUnlock() { xSemaphoreGive(queueMutex); }

// --- send queue ---
const int QUEUE_MAX = 8;
String pending[QUEUE_MAX];           // changes not sent yet, oldest first
unsigned long pendingAt[QUEUE_MAX];  // when each was read (millis)
int pendingCount = 0;
String lastOut;                // the last value that left the queue (sent or refused)
bool outOnce = false;
bool lastOutAccepted = false;  // the platform accepted lastOut
String lastSent;               // the last accepted value
unsigned long lastSentAt = 0;  // when it was sent
unsigned long lastDoneAt = 0;  // when the last send finished
bool attempted = false;
unsigned long retryAt = 0;
unsigned long backoffMs = 0;

// Queues a reading if it differs from the newest queued (or last sent) value.
// When the queue is full (sending keeps failing), the newest entry is
// replaced, so the earlier changes are kept and the current state is last.
// Caller holds the queue lock.
void enqueue(const String& payload, unsigned long now) {
  if (pendingCount > 0 ? payload == pending[pendingCount - 1] : (outOnce && payload == lastOut)) return;
  int slot = pendingCount == QUEUE_MAX ? QUEUE_MAX - 1 : pendingCount++;
  pending[slot] = payload;
  pendingAt[slot] = now;
}

void dropOldest() {
  for (int i = 1; i < pendingCount; i++) {
    pending[i - 1] = pending[i];
    pendingAt[i - 1] = pendingAt[i];
  }
  pendingCount--;
}

// One step of loop(): drop changes too old to show as current, then send the
// oldest queued value when allowed.
void sendStep() {
  queueLock();
  unsigned long now = millis();
  if (pendingCount == 0 && lastOutAccepted && now - lastSentAt >= HEARTBEAT_MS) {
    pending[0] = lastSent;
    pendingAt[0] = now;
    pendingCount = 1;
  }
  while (pendingCount > 1 && (long)(now - pendingAt[0]) > (long)MAX_QUEUE_AGE_MS) {
    Serial.printf("not sent, older than %lu ms: %s\\n", MAX_QUEUE_AGE_MS, pending[0].c_str());
    dropOldest();
  }
  bool ready = pendingCount > 0
    && !(attempted && now - lastDoneAt < (pendingCount > 1 ? QUEUE_INTERVAL_MS : MIN_INTERVAL_MS))
    && !(backoffMs > 0 && (long)(now - retryAt) < 0);
  String value = ready ? pending[0] : String();
  queueUnlock();
  if (!ready) return;

  PushResult result = ensureWiFi() ? pushValue(value) : PUSH_RETRY;

  queueLock();
  unsigned long done = millis();
  attempted = true;
  lastDoneAt = done;
  if (result == PUSH_RETRY) {
    backoffMs = backoffMs == 0 ? 1000 : min(backoffMs * 2, MAX_BACKOFF_MS);
    retryAt = done + backoffMs;
  } else if (result == PUSH_REJECTED_KEY) {
    Serial.println("DEVICE_KEY was refused (wrong or revoked key). Issue a new key on the platform, paste it into DEVICE_KEY and upload the sketch again. Trying again in 60 s.");
    backoffMs = REJECTED_RETRY_MS;
    retryAt = done + backoffMs;
  } else {
    // Sent, or refused for good: either way it leaves the queue. pending[0]
    // is still \`value\` - the sampling task only appends or replaces the last
    // slot, and only this function removes entries.
    if (result == PUSH_REFUSED_VALUE) Serial.printf("the platform refused this value (invalid_payload), dropped: %s\\n", value.c_str());
    backoffMs = 0;
    lastOut = value;
    outOnce = true;
    lastOutAccepted = result == PUSH_OK;
    if (lastOutAccepted) {
      lastSent = value;
      lastSentAt = done;  // the heartbeat counts from the end of a send
    }
    dropOldest();
  }
  queueUnlock();
}
// --- end send queue ---

// Start your sensors here (Wire.begin(), pinMode(), sensor.begin() ...).
// It runs once, before the first reading is taken.
void setupSensors() {
}

// Takes a reading every SAMPLE_MS in its own task, so a change is queued
// even while loop() waits for Wi-Fi or a send. buildPayload() runs here.
// vTaskDelay(1) always yields, even when buildPayload() takes longer than
// SAMPLE_MS (pulseIn, long averaging): otherwise the idle task could starve
// and the watchdog would reset the board.
void sampleTask(void*) {
  TickType_t wake = xTaskGetTickCount();
  for (;;) {
    String reading = buildPayload();
    queueLock();
    enqueue(reading, millis());
    queueUnlock();
    vTaskDelay(1);
    vTaskDelayUntil(&wake, pdMS_TO_TICKS(SAMPLE_MS));
  }
}

void setup() {
  Serial.begin(115200);
  secureClient.setInsecure();  // see the security note at the top
  secureClient.setHandshakeTimeout(HTTP_TIMEOUT_MS / 1000);  // seconds
  queueMutex = xSemaphoreCreateMutex();
  setupSensors();
  // On the core loop() runs on (core 1 on dual-core boards, away from Wi-Fi
  // and the idle task of core 0; core 0 on single-core boards).
  xTaskCreatePinnedToCore(sampleTask, "sample", 8192, NULL, 1, NULL, ARDUINO_RUNNING_CORE);
}

void loop() {
  sendStep();
  delay(20);
}
`;

  const curl = `curl -sS --max-time 10 -X POST ${shQuote(pushUrl)} -H ${shQuote(`apikey: ${anonKey}`)} -H 'Content-Type: application/json' -d ${shQuote(body)}`;

  return { sketch, curl, payloadExample: payload, pushUrl, payloadRules: PAYLOAD_RULES_KO };
}

/**
 * { pushUrl, payloadRules, payloadExample } - what the platform panel shows
 * without a key (e.g. after a reload). Same validation as buildDeviceGuide;
 * no key, no sketch, no curl.
 */
function buildDeviceInfo({ apiUrl, contract }) {
  if (typeof apiUrl !== 'string' || !apiUrl.trim()) throw new Error('device info: apiUrl is required');
  if (!/^https:\/\//.test(apiUrl)) throw new Error('device info: apiUrl must be an https:// URL');
  const { contract: c, errors } = validateContract(contract);
  if (!c) throw new Error(`device info: invalid contract: ${errors.join('; ')}`);
  return { pushUrl: `${apiUrl.replace(/\/+$/, '')}${RPC_PATH}`, payloadRules: PAYLOAD_RULES_KO, payloadExample: examplePayload(c) };
}

module.exports = { buildDeviceGuide, buildDeviceInfo, cString, heartbeatFor, maxQueueAgeFor, RPC_PATH, PAYLOAD_RULES_KO };
