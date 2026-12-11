import os
import zipfile


def build_package():
    base_dir = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    output_zip = os.path.join(base_dir, "lms-breakdown-v2.0.1.zip")

    included_dirs = ["assets", "src"]
    included_files = ["manifest.json"]

    with zipfile.ZipFile(output_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in included_files:
            file_path = os.path.join(base_dir, f)
            if os.path.exists(file_path):
                zf.write(file_path, f)
                print(f"Added: {f}")

        for d in included_dirs:
            dir_path = os.path.join(base_dir, d)
            for root, _, files in os.walk(dir_path):
                for file in files:
                    full_path = os.path.join(root, file)
                    rel_path = os.path.relpath(full_path, base_dir)
                    zf.write(full_path, rel_path)
                    print(f"Added: {rel_path}")

    print(f"\nCreated package: {output_zip} ({os.path.getsize(output_zip):,} bytes)")


if __name__ == "__main__":
    build_package()
