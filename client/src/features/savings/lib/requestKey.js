const randomKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0")
  ).join("");

/**
 * One key per intended transaction. Submitting the same details again
 * after an error reuses the key, so money that did go through isn't
 * moved twice; different details, or a new one after done(), get a new key.
 */
export const createRequestKeys = () => {
  let current = null;

  return {
    keyFor(details) {
      const signature = JSON.stringify(details);
      if (current?.signature !== signature) {
        current = { signature, key: randomKey() };
      }
      return current.key;
    },
    done() {
      current = null;
    },
  };
};
