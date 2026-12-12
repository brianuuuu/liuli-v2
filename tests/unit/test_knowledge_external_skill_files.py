import io
import zipfile
from pathlib import Path

import pytest

from invest_assistant.modules.knowledge_base import service


def write(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


@pytest.fixture()
def skill_root(tmp_path, monkeypatch):
    root = tmp_path / "external" / "skills"
    root.mkdir(parents=True)
    monkeypatch.setattr(service, "EXTERNAL_SKILL_ROOT", root)
    monkeypatch.setattr(service, "EXTERNAL_ROOT", root.parent)
    monkeypatch.setattr(service, "PROJECT_ROOT", tmp_path)
    return root


def test_scan_external_skills_reads_skill_directories_from_frontmatter(skill_root):
    write(
        skill_root / "alpha-skill" / "SKILL.md",
        "---\nname: Alpha Skill\ndescription: Alpha description\nstatus: draft\nversion: 1.2.0\n---\n\n# Alpha\n",
    )
    write(skill_root / "fallback-skill" / "SKILL.md", "# Fallback\n")
    write(skill_root / "ignored-without-skill" / "README.md", "# Ignored\n")

    items = service.scan_external_skills()

    assert [item.slug for item in items] == ["alpha-skill", "fallback-skill"]
    assert items[0].name == "Alpha Skill"
    assert items[0].description == "Alpha description"
    assert items[0].status == "draft"
    assert items[0].version == "1.2.0"
    assert items[0].skill_path == "alpha-skill/SKILL.md"
    assert items[1].name == "fallback-skill"
    assert items[1].description == ""
    assert items[1].status == "active"
    assert items[1].version is None


def test_list_external_skill_files_returns_read_only_tree(skill_root):
    write(skill_root / "alpha-skill" / "SKILL.md", "---\nname: Alpha\n---\n")
    write(skill_root / "alpha-skill" / "references" / "guide.md", "# Guide\n")
    write(skill_root / "alpha-skill" / "scripts" / "run.py", "print('ok')\n")

    tree = service.list_external_skill_files("alpha-skill")

    assert tree.name == "alpha-skill"
    assert tree.path == "alpha-skill"
    assert tree.type == "directory"
    assert [child.name for child in tree.children] == ["references", "scripts", "SKILL.md"]
    references = tree.children[0]
    assert references.children[0].path == "alpha-skill/references/guide.md"


def test_read_external_skill_file_rejects_directories_missing_files_and_path_escape(skill_root):
    write(skill_root / "alpha-skill" / "SKILL.md", "---\nname: Alpha\n---\n\n# Alpha\n")
    write(skill_root / "alpha-skill" / "references" / "guide.md", "# Guide\n")

    content = service.read_external_skill_file("alpha-skill/references/guide.md")

    assert content.path == "alpha-skill/references/guide.md"
    assert content.content == "# Guide\n"

    for invalid_path, expected in [
        ("../outside.md", "external skill file path is outside root"),
        ("alpha-skill", "external skill path is not a file"),
        ("alpha-skill/missing.md", "external skill file not found"),
    ]:
        with pytest.raises(ValueError, match=expected):
            service.read_external_skill_file(invalid_path)


def test_scan_and_read_grouped_client_external_skills(skill_root):
    write(
        skill_root / "flat-skill" / "SKILL.md",
        "---\nname: Flat Skill\n---\n\n# Flat\n",
    )
    write(
        skill_root / "flat-skill" / "references" / "SKILL.md",
        "# Nested file inside flat skill should not be scanned as separate skill\n",
    )
    write(
        skill_root / "codex" / "liuli-stock-rater" / "SKILL.md",
        "---\nname: liuli-stock-rater\ndescription: Codex rater\n---\n\n# Rater\n",
    )
    write(
        skill_root / "codex" / "liuli-stock-rater" / "references" / "guide.md",
        "# Codex Guide\n",
    )
    write(
        skill_root / "gemini" / "liuli-stock-rater" / "SKILL.md",
        "---\nname: liuli-stock-rater\ndescription: Gemini rater\n---\n\n# Gemini Rater\n",
    )
    write(skill_root / ".hidden" / "ignored-skill" / "SKILL.md", "# Ignored\n")

    items = service.scan_external_skills()

    assert [(item.slug, item.name, item.skill_path) for item in items] == [
        ("codex/liuli-stock-rater", "liuli-stock-rater", "codex/liuli-stock-rater/SKILL.md"),
        ("flat-skill", "Flat Skill", "flat-skill/SKILL.md"),
        ("gemini/liuli-stock-rater", "liuli-stock-rater", "gemini/liuli-stock-rater/SKILL.md"),
    ]

    tree = service.list_external_skill_files("codex/liuli-stock-rater")
    assert tree.name == "liuli-stock-rater"
    assert tree.path == "codex/liuli-stock-rater"
    assert [child.path for child in tree.children] == [
        "codex/liuli-stock-rater/references",
        "codex/liuli-stock-rater/SKILL.md",
    ]

    content = service.read_external_skill_file("codex/liuli-stock-rater/references/guide.md")
    assert content.path == "codex/liuli-stock-rater/references/guide.md"
    assert content.content == "# Codex Guide\n"


def test_external_skill_metadata_and_archive_packaging(skill_root):
    write(
        skill_root / "codex" / "liuli-stock-rater" / "SKILL.md",
        "---\nname: liuli-stock-rater\ndescription: Codex rater\n---\n\n# 琉璃标的评分员\n",
    )
    write(
        skill_root / "codex" / "liuli-stock-rater" / "agents" / "openai.yaml",
        "interface:\n  display_name: 琉璃标的评分员（YAML）\n  short_description: 中文简介优先展示\n",
    )
    write(
        skill_root / "codex" / "liuli-stock-rater" / "references" / "guide.md",
        "# Guide\n",
    )
    write(
        skill_root / "codex" / "liuli-stock-rater" / "scripts" / "__pycache__" / "ignored.pyc",
        "pyc",
    )
    write(
        skill_root / "gemini" / "liuli-track-analyst" / "SKILL.md",
        "---\nname: liuli-track-analyst\ndescription: Fallback desc\n---\n\n# 琉璃赛道分析师\n",
    )

    items = {item.slug: item for item in service.scan_external_skills()}
    assert items["codex/liuli-stock-rater"].display_name == "琉璃标的评分员（YAML）"
    assert items["codex/liuli-stock-rater"].description == "中文简介优先展示"
    assert items["codex/liuli-stock-rater"].client == "codex"
    assert items["gemini/liuli-track-analyst"].display_name == "琉璃赛道分析师"
    assert items["gemini/liuli-track-analyst"].description == "Fallback desc"
    assert items["gemini/liuli-track-analyst"].client == "gemini"

    filename, payload = service.build_external_skill_archive("codex/liuli-stock-rater")
    assert filename == "liuli-stock-rater.zip"
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        assert archive.namelist() == [
            "liuli-stock-rater/agents/openai.yaml",
            "liuli-stock-rater/references/guide.md",
            "liuli-stock-rater/SKILL.md",
        ]

    for invalid_slug, expected in [
        ("", "external skill slug is required"),
        ("../outside", "external skill file path is outside root"),
        ("codex", "external skill path is not a valid skill directory"),
        ("codex/missing", "external skill path not found"),
    ]:
        with pytest.raises(ValueError, match=expected):
            service.build_external_skill_archive(invalid_slug)
