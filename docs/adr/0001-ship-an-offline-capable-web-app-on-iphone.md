# Ship an offline-capable web app on iPhone

The first iPhone release will be an installable Safari Home Screen web app, which gives readers a way to install it without an Apple developer fee. After initial setup and a completed import, the reader must be able to cold-launch in airplane mode, open that comic, turn pages, and resume from saved progress after closing and reopening the app.

## Consequences

Test the Home Screen app on a physical iPhone before release. A fresh installation needs an initial online visit, and locally stored books need to be reimported if iOS or the reader clears the app's data. Keep the original files in the reader's control and expose a clear status when a book is available offline.
