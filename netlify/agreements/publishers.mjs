// Computers allowed to publish agreements to this site.
//
// Each entry is the SHA-256 fingerprint of a publishing key. The key itself stays in the Cornerstone app's
// keyring on the business's computer and is never stored here, so this file holds nothing secret.
// In Cornerstone, Settings → Online agreements shows the fingerprint to add.
export const PUBLISHERS = [
  // The business's computer that runs Cornerstone (added December 1, 2026).
  '44dc73b50bfff68219de85edcd615ef364c70739deb50065a0d2647f4f700141',
];
