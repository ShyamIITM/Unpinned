# Unpinned

See the hidden data inside your files and choose what to remove before you share them.

Photos and videos from phones usually carry the place they were taken, the phone model and serial number, and the date and time. Documents carry names, companies, comments and sometimes deleted text. Unpinned lists all of it in plain language, ticks the private items for you, and saves a cleaned copy.

- **Runs entirely in your browser.** Nothing is uploaded. It keeps working offline after the page loads.
- **The content isn't touched.** Only metadata is removed. The page proves it: every pixel is compared for photos, page content for PDFs, and the video data for MP4/MOV.
- **You decide.** Keep anything, keep only an approximate location, or keep only the date. Presets cover common cases.
- **Checks the picture itself.** It finds faces, email addresses, phone numbers, card, Aadhaar and PAN numbers, number plates and QR codes in photos and screenshots, and can hide them. You can also drag a box over anything else. Hiding areas means the picture is saved again; the page says so and shows exactly which pixels changed.
- **Batch and compare.** Clean many files at once into a ZIP, or check whether two photos came from the same phone.

Supports JPEG, PNG, PDF, Word, Excel, PowerPoint, MP4 and MOV.

## Files
- `js/jpeg.js`, `js/analyze.js`: JPEG/EXIF reading and rewriting
- `js/png.js`, `js/pdf.js`, `js/office.js`, `js/video.js`: the other formats
- `js/visible.js`: finding and hiding faces, text and QR codes in the picture
- `js/app.js`: the interface
- `vendor/`: pdf-lib, tesseract.js, MediaPipe face detection and jsQR, with their licences in `vendor/licenses/`
- `data/places.txt`: town names from GeoNames (CC BY 4.0)

Run locally with `python -m http.server` and open http://localhost:8000.
