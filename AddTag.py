
import os
import random
from datetime import datetime

# ---------------- CONFIGURATION ----------------

FOLDER = "./data/NAME/"

# Only process files modified after this date
DATE_LIMIT = datetime(2026, 11, 5)

# Percentage of eligible files to tag (e.g. 25 = 25%)
PERCENTAGE = 90

# Tag to add
TAG_TO_ADD = "3d"

# ------------------------------------------------

eligible_files = []

# Find PNG files and create missing associated TXT files
for root, dirs, files in os.walk(FOLDER):
    for filename in files:
        if filename.lower().endswith(".png"):
            png_path = os.path.join(root, filename)

            # Create associated TXT filename
            txt_path = os.path.splitext(png_path)[0] + ".txt"

            # Create empty TXT file if it doesn't exist
            if not os.path.exists(txt_path):
                open(txt_path, "w", encoding="utf-8").close()


# Find eligible TXT files recursively
for root, dirs, files in os.walk(FOLDER):
    for filename in files:
        if filename.lower().endswith(".txt"):
            filepath = os.path.join(root, filename)

            modified = datetime.fromtimestamp(
                os.path.getmtime(filepath)
            )

            if modified <= DATE_LIMIT:
                continue

            # Read existing content
            with open(filepath, "r", encoding="utf-8") as file:
                content = file.read()

            # Extract existing comma-separated tags
            existing_tags = [
                tag.strip()
                for tag in content.split(",")
            ]

            # Only include files without the tag
            if TAG_TO_ADD not in existing_tags:
                eligible_files.append(filepath)


# Randomly select the requested percentage
number_to_tag = round(
    len(eligible_files) * PERCENTAGE / 100
)

selected_files = random.sample(
    eligible_files,
    number_to_tag
)


# Add tag to selected files
for filepath in selected_files:

    with open(filepath, "r", encoding="utf-8") as file:
        content = file.read()

    if content.strip():
        new_content = content.rstrip() + "," + TAG_TO_ADD
    else:
        new_content = TAG_TO_ADD

    with open(filepath, "w", encoding="utf-8") as file:
        file.write(new_content)


# Print results
print("-" * 40)
print("Tagging results")
print("-" * 40)

print(f"Eligible files (without tag): {len(eligible_files)}")
print(f"Percentage requested: {PERCENTAGE}%")
print(f"Files tagged: {number_to_tag}")

print("-" * 40)