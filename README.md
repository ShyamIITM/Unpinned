# Unpinned

See the hidden data inside your photos and choose what to remove before you share them.

Photos from phones usually carry metadata: the GPS position where they were taken, the phone model and serial numbers, the owner's name, and the date and time. Unpinned lists all of it in plain language, ticks the private items for you, and saves a cleaned copy.

- **Runs entirely in your browser.** Nothing is uploaded.
- **The picture is never re-saved.** Only metadata is removed; the compressed image data is copied byte for byte. The page proves it by comparing every pixel and showing a SHA-256 fingerprint of the image data before and after.
- **You decide.** Keep the date, camera settings or anything else you want.

Currently supports JPEG photos (EXIF, XMP, IPTC, comments, embedded previews).

## Files
- `js/jpeg.js`: reads JPEG segments and EXIF, and rewrites the EXIF block with only the kept fields
- `js/app.js`: the interface
- `sample.jpg`: a test photo with made-up metadata (the location is fictional)

Run locally with `python -m http.server` and open http://localhost:8000.
