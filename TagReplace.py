from pathlib import Path

# Folder relative to the script's location
folder = Path(__file__).parent / "data/exports/NAME"

# Go through all .txt files in the folder
for file_path in folder.glob("*.txt"):
    content = file_path.read_text(encoding="utf-8")

    # Replace tag 'a' with tag 'b'
    content = content.replace("a", "b")

    # Save the modified content
    file_path.write_text(content, encoding="utf-8")

    print(f"Updated: {file_path.name}")

print("Done!")