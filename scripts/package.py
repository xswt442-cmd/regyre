#!/usr/bin/env python3
import argparse, os, re, shutil, subprocess, tarfile, tempfile, zipfile
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
TARGETS = {"linux": ("linux", "amd64", "tar.gz"), "windows": ("windows", "amd64", "zip")}

def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("version", help="release version, for example v0.0.1")
    parser.add_argument("target", choices=TARGETS)
    args = parser.parse_args()
    if not re.fullmatch(r"v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?", args.version):
        parser.error("version must look like v1.2.3")
    web_dist = ROOT / "web" / "dist"
    if not (web_dist / "index.html").is_file() or not any((web_dist / "assets").glob("*")):
        raise SystemExit("web/dist is missing or incomplete; build the web app first")

    goos, goarch, suffix = TARGETS[args.target]
    archive_name = f"regyre-{args.version}-{goos}-{goarch}.{suffix}"
    output = ROOT / "dist" / archive_name
    output.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".package-", dir=output.parent) as temp:
        stage, root_name = Path(temp), archive_name.removesuffix(f".{suffix}")
        package = stage / root_name
        package.mkdir()
        executable = package / ("regyre.exe" if args.target == "windows" else "regyre")
        environment = os.environ | {"CGO_ENABLED": "0", "GOOS": goos, "GOARCH": goarch}
        result = subprocess.run(
            ["go", "build", "-trimpath", "-o", executable, "./cmd/regyre"],
            cwd=ROOT, env=environment,
        )
        if result.returncode:
            raise SystemExit(f"go build failed with exit code {result.returncode}")
        executable.chmod(0o755)
        shutil.copytree(web_dist, package / "web" / "dist")
        shutil.copy2(ROOT / ".env.example", package / ".env.example")
        shutil.copy2(ROOT / "LICENSE", package / "LICENSE")
        readme = (ROOT / "scripts" / "package-readme.md").read_text(encoding="utf-8")
        (package / "README.md").write_text(readme.replace("{{VERSION}}", args.version), encoding="utf-8")

        temporary_archive = stage / archive_name
        if suffix == "tar.gz":
            def normalize(info: tarfile.TarInfo) -> tarfile.TarInfo:
                info.uid = info.gid = 0
                info.uname = info.gname = ""
                info.mode = 0o755 if info.isdir() or info.name.endswith("/regyre") else 0o644
                return info
            with tarfile.open(temporary_archive, "w:gz") as archive:
                archive.add(package, arcname=root_name, filter=normalize)
        else:
            with zipfile.ZipFile(temporary_archive, "w", zipfile.ZIP_DEFLATED) as archive:
                for path in [package, *sorted(package.rglob("*"))]:
                    arcname = PurePosixPath(root_name, path.relative_to(package)).as_posix()
                    archive.write(path, arcname)
        os.replace(temporary_archive, output)
    print(f"created {output.relative_to(ROOT)}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
