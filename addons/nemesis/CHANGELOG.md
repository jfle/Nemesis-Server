# Changelog

## 1.2.4

- Installs from the Home Assistant Add-on Store: add `https://github.com/jfle/Nemesis-Server` as a repository.
- No options needed on a fresh install. The add-on finds this host's home network address and points TV pairing QR codes at its own Home Assistant panel, which signs the phone in and lists the waiting TV.
- With remote access on, pairing QR codes still open the Home Assistant panel instead of the remote `/device` page, which has no browser sign-in.
- New optional `pairing_url` option to override the pairing link.
- The Home Assistant config folder is mounted read-only (it is only read for the optional `nemesis.db` seed).
- The console shows the remote address and the certificate fingerprint in the player's format.
