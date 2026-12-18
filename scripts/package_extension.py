import json
import zipfile
from pathlib import Path


def build_package():
    base_dir = Path(__file__).resolve().parents[1]
    manifest_path = base_dir / "manifest.json"
    version = json.loads(manifest_path.read_text(encoding="utf-8"))["version"]
    output_zip = base_dir / f"lms-breakdown-v{version}.zip"

    included_files = [manifest_path, base_dir / "README.md"]
    for directory in ("assets", "src"):
        included_files.extend(sorted(path for path in (base_dir / directory).rglob("*") if path.is_file()))

    with zipfile.ZipFile(output_zip, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in included_files:
            relative_path = path.relative_to(base_dir).as_posix()
            archive.write(path, relative_path)
            print(f"Added: {relative_path}")

    print(f"\nCreated package: {output_zip} ({output_zip.stat().st_size:,} bytes)")


if __name__ == "__main__":
    build_package()
