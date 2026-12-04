
import os
import shutil
from pathlib import Path
from datetime import datetime

# ================= CONFIGURATION =================

SOURCE_FOLDER = Path("data/exports")
OUTPUT_FOLDER = Path("data/exports/NAME")

# Only include files modified on or after this date
START_DATE = datetime(2026, 11, 4)

# Supported file extensions
IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}

# =================================================


def main():
    OUTPUT_FOLDER.mkdir(parents=True, exist_ok=True)

    # Find all eligible images recursively
    images = []

    for file in SOURCE_FOLDER.rglob("*"):
        if not file.is_file():
            continue

        if file.suffix.lower() not in IMAGE_EXTENSIONS:
            continue

        modified = datetime.fromtimestamp(file.stat().st_mtime)

        if modified >= START_DATE:
            images.append(file)

    # Sort for consistent numbering
    images.sort(key=lambda x: str(x).lower())

    count = 1

    for image in images:
        # Find matching TXT file in the same folder
        txt_file = image.with_suffix(".txt")

        if not txt_file.exists():
            txt_file = image.with_suffix(".TXT")

        # Copy image
        new_image = OUTPUT_FOLDER / f"{count}{image.suffix.lower()}"
        shutil.copy2(image, new_image)

        # Copy matching TXT, if present
        if txt_file.exists():
            new_txt = OUTPUT_FOLDER / f"{count}.txt"
            shutil.copy2(txt_file, new_txt)

        print(f"{image} -> {new_image}")

        count += 1

    print(f"\nFinished! Copied {count - 1} images.")
    print(f"Output folder: {OUTPUT_FOLDER.resolve()}")


if __name__ == "__main__":
    main()
