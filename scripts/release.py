"""Check the release inputs and render notes from the packaged artifacts."""
import argparse
import hashlib
import json
import re
from datetime import date
from pathlib import Path
from urllib.parse import unquote


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def check_docs():
    root = Path("docs/development")
    docs = [Path("README.md"), Path("README.en.md"), Path("AGENTS.md"),
            *Path(".github").glob("*.md"), *root.glob("*.md")]
    for path in docs:
        if path.parent == root and path.name != "RELEASE.md":
            base = path.name.removesuffix(".md").rsplit(".", 1)[0]
            for lang in ("zh-CN", "en"):
                require((root / f"{base}.{lang}.md").is_file(), f"Missing {base}.{lang}.md")
        for ref in re.findall(r"\]\(([^)\s]+)", path.read_text(encoding="utf-8")):
            link = unquote(ref.split("#")[0])
            if link and not re.match(r"^[a-z]+:", link):
                require((path.parent / link).exists(), f"{path}: broken link {ref}")


def changes(tag):
    version = json.loads(Path("web/package.json").read_text())["version"]
    require(tag == "v" + version and re.fullmatch(r"v\d+\.\d+\.\d+", tag), "Invalid tag or version")
    for directory in (Path("web"), Path("deploy/worker")):
        lock = json.loads((directory / "package-lock.json").read_text())
        package = json.loads((directory / "package.json").read_text())
        require(package["version"] == lock["version"] == lock["packages"][""]["version"] == version,
                f"Version mismatch in {directory}")
    log = Path("CHANGELOG.md").read_text(encoding="utf-8")
    require(not re.search(r"登[录入]|账[户号]|密码|sign[ -]?in|log[ -]?in|password|owner account", log, re.I),
            "Unexpected account details in changelog")
    sections = [s for s in re.split(r"^## ", log, flags=re.M) if s.startswith(f"[{version}]")]
    require(len(sections) == 1, "Expected one version section")
    title, body = sections[0].split("\n", 1)
    require(title.startswith(f"[{version}] - "), "Missing release date")
    date.fromisoformat(title.split(" - ")[1])
    parts = re.split(r"^### (.+)$", body, flags=re.M)
    require(parts[1::2] == ["简体中文", "English"], "Expected Chinese and English sections")
    require(parts[2].count("\n- ") == parts[4].count("\n- ") > 0, "Mismatched release entries")
    return parts[2].strip(), parts[4].strip()


def render(tag, directory, sections):
    names = [f"regyre-{tag}-{suffix}" for suffix in ("linux-amd64.tar.gz", "windows-amd64.zip")]
    sums = []
    for name in names:
        with (directory / name).open("rb") as stream:
            sums.append(f"{hashlib.file_digest(stream, 'sha256').hexdigest()}  {name}\n")
    (directory / "SHA256SUMS").write_text("".join(sums), encoding="ascii", newline="\n")
    url = f"https://github.com/xswt442-cmd/regyre/releases/download/{tag}"
    downloads = "\n".join(f"- [{n}]({url}/{n})" for n in [*names, "SHA256SUMS"])
    zh, en = sections
    print(f"""# regyre {tag}

### 简体中文

{zh}

**下载与校验**

{downloads}

两个包均未签名。用 `sha256sum` 或 PowerShell 的 `Get-FileHash` 核对 SHA256SUMS。解压后按包内说明连接 PostgreSQL 并启动。

### English

{en}

**Download and verify**

{downloads}

Both packages are unsigned. Compare the output of `sha256sum` or PowerShell `Get-FileHash` with SHA256SUMS. Extract the archive and follow the included instructions to connect to PostgreSQL and start regyre.""")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("tag")
    parser.add_argument("--assets", type=Path)
    args = parser.parse_args()
    check_docs()
    sections = changes(args.tag)
    if args.assets:
        render(args.tag, args.assets, sections)
    else:
        print(*sections, sep="\n\n")
