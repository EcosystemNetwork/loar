/** Short form of an account ID, for people without a display name. */
export function shortAddress(address: string | undefined, head = 6, tail = 4): string {
  if (!address) return '';
  return address.length > head + tail
    ? `${address.slice(0, head)}…${address.slice(-tail)}`
    : address;
}
