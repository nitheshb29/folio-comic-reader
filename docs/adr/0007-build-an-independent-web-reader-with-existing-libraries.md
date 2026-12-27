# Build an independent web reader with existing libraries

Build a new installable web client for Windows and iPhone and use established libraries to read CBZ, CBR and PDF. Yue is the closest web fork candidate, but its parser extracts all archive entries and loads whole local PDFs during import. A fork would still need work on memory use, offline storage, and our progress-only sync with private device pairing.

Share navigation, zoom and reading position across the three formats. Validate the candidate archive and PDF libraries against large local files on a physical iPhone before committing to their exact versions and import strategies. [Yue archive parser](https://github.com/NoraH1to/yue/blob/main/src/parsers/comic/index.ts) · [Yue PDF parser](https://github.com/NoraH1to/yue/blob/main/src/parsers/pdf/index.ts)
