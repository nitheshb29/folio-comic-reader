# Folio data and privacy

This page describes how the Folio web app and its optional pairing service handle data.

| Feature | Data and destination |
| --- | --- |
| Local reading | Imported comic files, your library, reading progress, and settings are stored in your browser profile. Folio processes pages and runs panel detection on your device. |
| Guided reading | When the model is first needed, the browser can request the pinned model file from Hugging Face and cache a copy. This is a file download. The model request does not upload pages from your comics. |
| Device pairing | Approved devices copy missing comic files directly over a WebRTC data channel. Folio uses a Cloudflare STUN server for connection setup and encrypted signaling messages through the sync service. |
| Progress sync | The hosted Cloudflare D1 service stores encrypted page-position records, lookup identifiers, and revision numbers for paired devices. Folio does not require an email address or user account for this feature. |
| Optional Google Drive library | Folio requests access to files it creates or you explicitly authorize. The browser sends comics you choose to upload directly to your Google Drive and stores saved page numbers in private file metadata. Google authorization is kept in an encrypted, HTTP-only cookie on the Folio site. Disconnecting clears this browser’s Drive session. You can remove cloud copies in My Drive and revoke Folio’s access in your Google Account. |

Manual pairing stores a temporary connection invite in Cloudflare D1. The invite can be used once within five minutes. Creating a new code clears expired invites. The service uses IP-based counters that expire after five minutes to limit attempts. After confirmation, the devices exchange the key material for progress sync over their direct connection.

Once a new connection message is written, it is readable for up to 55 seconds. Later connection writes clean up expired messages. Synced page records have no automatic expiration in the current service. Unpair on both devices to stop sync. Unpairing removes local pairing settings and does not delete existing server-side records.

To remove an imported book from a device, remove it from the shelf and, if paired, remove it from the other device as well. To remove all Folio data from a browser profile, clear the site's data in browser settings. This removes locally stored books, settings, and cached files. Keep independent copies of your originals.

The hosted app is served by Cloudflare. Model downloads go to Hugging Face. These services receive standard network request information when contacted. Their policies describe their handling of that information. [Cloudflare privacy policy](https://www.cloudflare.com/privacypolicy/) · [Hugging Face privacy policy](https://huggingface.co/privacy)
