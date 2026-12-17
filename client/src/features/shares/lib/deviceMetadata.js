/**
 * Device details recorded for anonymous public-link edits, as rows for
 * the owner's activity view. Unknown values read "Not available": never
 * guessed. These describe a device, not a person.
 */

export const NOT_AVAILABLE = "Not available";

const DEVICE_TYPES = {
  desktop: "Desktop",
  mobile: "Mobile",
  tablet: "Tablet",
};

const join = (...parts) => parts.filter(Boolean).join(" ");

export const deviceLabel = (client) => {
  const type = DEVICE_TYPES[client?.deviceType] || null;
  const os = client?.os ? join(client.os, client.osVersion) : null;

  if (type && os) return `${type} · ${os}`;
  return type || os || NOT_AVAILABLE;
};

export const browserLabel = (client) =>
  client?.browser ? join(client.browser, client.browserVersion) : NOT_AVAILABLE;

export const locationLabel = (client) => {
  const loc = client?.location;
  const parts = [loc?.city, loc?.region, loc?.country].filter(Boolean);
  return parts.length ? parts.join(", ") : NOT_AVAILABLE;
};

/**
 * [{ label, value }] for the expandable details, or null when the
 * record carries no device details (accounts, older records).
 * `editedAt` is formatted by the caller.
 */
export const deviceRows = (client, editedAt) => {
  if (!client) return null;

  return [
    { label: "Edited", value: editedAt || NOT_AVAILABLE },
    { label: "Device", value: deviceLabel(client) },
    { label: "Browser", value: browserLabel(client) },
    { label: "Approx. location", value: locationLabel(client) },
  ];
};
