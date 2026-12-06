// Device frames for the preview panel.
//
// The preview used to size itself from whatever space was left over
// (width: min(390px, 100%) with a flexible height), so the "phone" stretched
// and squashed as the window resized or the code panel opened - which is not
// a phone, and tells you nothing about how the app will actually look.
//
// These are CSS pixel sizes. The iframe is laid out at exactly this size and
// the whole frame is then scaled to fit the available height, so the app
// inside always reflows as a phone of these dimensions no matter how large
// the panel is - the same thing a browser's device toolbar does.
//
// A device PICKER is still to come; this is the list it will choose from, and
// DEFAULT_DEVICE is what it starts on.
export type Device = { id: string; label: string; width: number; height: number };

export const DEVICES: Device[] = [
  { id: 'phone', label: '일반 휴대폰', width: 390, height: 844 },
  { id: 'phone-small', label: '작은 휴대폰', width: 360, height: 740 },
  { id: 'phone-large', label: '큰 휴대폰', width: 430, height: 932 },
];

export const DEFAULT_DEVICE = DEVICES[0];

// Thickness of the drawn bezel on each side, so the outer size of the frame
// can be computed without reading it back out of the DOM.
export const BEZEL = 8;

export function outerSize(device: Device) {
  return { width: device.width + BEZEL * 2, height: device.height + BEZEL * 2 };
}
