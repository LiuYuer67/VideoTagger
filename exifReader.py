import json
import struct
from pathlib import Path
from collections import Counter





# ============================================================
# CONFIGURATION
# ============================================================

# Folder containing your .txt caption files.
# Leave empty ("") or None to use original metadata.
tagCountFolder = "./data/exports/NAME"


# Set to None to use the original ss_tag_frequency key.
# Kohya datasets commonly use "1_".
tagFrequencyKey = "1_"

model_path = "TEST.safetensors"


# ============================================================
# TAG COUNTER
# ============================================================

def count_tags(folder):
    tag_counts = Counter()

    folder = Path(folder)

    if not folder.is_dir():
        raise FileNotFoundError(
            f"Tag count folder does not exist: {folder}"
        )

    for filepath in folder.glob("*.txt"):
        with open(filepath, "r", encoding="utf-8") as file:
            for line in file:
                tags = line.strip().split(",")

                for tag in tags:
                    tag = tag.strip()

                    if tag:
                        tag_counts[tag] += 1

    return dict(tag_counts.most_common())


# ============================================================
# SAFETENSORS METADATA READER
# ============================================================

def read_safetensors_metadata(file_path):
    file_path = Path(file_path)

    with open(file_path, "rb") as f:
        header_size_bytes = f.read(8)

        if len(header_size_bytes) != 8:
            raise ValueError("Invalid Safetensors file.")

        header_size = struct.unpack("<Q", header_size_bytes)[0]

        if header_size > file_path.stat().st_size - 8:
            raise ValueError("Invalid Safetensors header size.")

        header_data = f.read(header_size)
        header = json.loads(header_data.decode("utf-8"))

    metadata = header.get("__metadata__", {})

    return metadata


# ============================================================
# DISPLAY SS_TAG_FREQUENCY
# ============================================================

def display_tag_frequency(file_path):

    metadata = read_safetensors_metadata(file_path)

    # Get original tag frequency
    original_frequency = metadata.get("ss_tag_frequency")

    if original_frequency is None:
        print("No ss_tag_frequency found in this model.")
        return

    try:
        original_frequency = json.loads(original_frequency)
    except (TypeError, json.JSONDecodeError):
        print("Invalid ss_tag_frequency JSON data:")
        print(original_frequency)
        return

    print("\n" + "=" * 55)
    print("SS_TAG_FREQUENCY")
    print("=" * 55)

    # If folder is configured, replace with new counts
    if tagCountFolder and str(tagCountFolder).strip():

        print("\nCounting tags from caption files...")

        new_tag_counts = count_tags(tagCountFolder)

        # Preserve the original dataset key if not specified
        if tagFrequencyKey is None:
            dataset_key = next(iter(original_frequency), "1_")
        else:
            dataset_key = tagFrequencyKey

        updated_frequency = {
            dataset_key: new_tag_counts
        }

        print("\nUsing newly calculated tag frequencies.")

    else:
        updated_frequency = original_frequency

        print("\nUsing original embedded tag frequencies.")

    # Display result
    print("\n" + json.dumps(
        updated_frequency,
        indent=4,
        ensure_ascii=False
    ))

    print("\n" + "=" * 55)


# ============================================================
# MAIN
# ============================================================

display_tag_frequency(model_path)
