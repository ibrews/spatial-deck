"""Read the JS data literals used by deck authoring tools without executing deck code."""
import json
import re
from pathlib import Path

SPACE = re.compile(r"(?:\s+|//[^\r\n]*|/\*[\s\S]*?\*/)*")
KEY = re.compile(r"[A-Za-z_$][\w$]*")
NUMBER = re.compile(r"-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?")
ESCAPES = {"b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t", "v": "\v", "0": "\0"}


class LiteralReader:
    def __init__(self, source, start):
        self.source = source
        self.pos = start

    def error(self, msg):
        return ValueError(f"{msg} at line {self.source.count(chr(10), 0, self.pos) + 1}")

    def peek(self):
        self.pos = SPACE.match(self.source, self.pos).end()
        return self.source[self.pos:self.pos + 1]

    def string(self, quote):
        self.pos += 1
        chars = []
        while self.pos < len(self.source):
            ch = self.source[self.pos]
            self.pos += 1
            if ch == quote:
                # Join UTF-16 surrogate pairs (e.g. JSON-escaped emoji).
                return "".join(chars).encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")
            if quote == "`" and ch == "$" and self.source.startswith("{", self.pos):
                raise self.error("template interpolation is not a data literal")
            if ch in "\r\n" and quote != "`":
                raise self.error("newline in string")
            if ch != "\\":
                chars.append(ch)
                continue
            esc = self.source[self.pos:self.pos + 1]
            self.pos += 1
            if esc in ("x", "u"):
                width = 4 if esc == "u" else 2
                digits = self.source[self.pos:self.pos + width]
                if not re.fullmatch(r"[\da-fA-F]{%d}" % width, digits):
                    raise self.error("invalid character escape")
                chars.append(chr(int(digits, 16)))
                self.pos += width
            elif esc not in ("\r", "\n"):
                chars.append(ESCAPES.get(esc, esc))
            elif esc == "\r" and self.source.startswith("\n", self.pos):
                self.pos += 1
        raise self.error("unterminated string")

    def value(self):
        ch = self.peek()
        if ch in ("'", '"', "`"):
            return self.string(ch)
        if ch in ("[", "{"):
            array = ch == "["
            closing = "]" if array else "}"
            result = [] if array else {}
            self.pos += 1
            while self.peek() != closing:
                if array:
                    result.append(self.value())
                else:
                    if self.peek() in ("'", '"'):
                        key = self.string(self.peek())
                    else:
                        m = KEY.match(self.source, self.pos)
                        if not m:
                            raise self.error("expected object key")
                        key = m[0]
                        self.pos = m.end()
                    if self.peek() != ":":
                        raise self.error("expected colon")
                    self.pos += 1
                    result[key] = self.value()
                if self.peek() == closing:
                    break
                if self.peek() != ",":
                    raise self.error("expected comma")
                self.pos += 1
            self.pos += 1
            return result
        match = NUMBER.match(self.source, self.pos) or KEY.match(self.source, self.pos)
        if match and (match.re is NUMBER or match[0] in ("true", "false", "null")):
            self.pos = match.end()
            return json.loads(match[0])
        raise self.error("expected a data literal")


def declaration(source, name):
    """Return (declaration start, literal end, value), or None if absent."""
    match = re.search(r"^[ \t]*const\s+" + re.escape(name) + r"\s*=\s*", source, re.M)
    if not match:
        return None
    reader = LiteralReader(source, match.end())
    value = reader.value()
    end = reader.pos
    # A member lookup or other expression after a literal is not literal data.
    following = reader.peek()
    if following not in (";", "") and not source[reader.pos:].lower().startswith("</script>") and (
            "\n" not in source[end:reader.pos] or following in ".([+-*/?:&|"):
        raise reader.error(f"unexpected expression after {name}")
    return match.start(), end, value


def extract_const(html_path: Path, name: str):
    found = declaration(html_path.read_text(encoding="utf-8"), name)
    return found[2] if found else None


def extract_sections(html_path: Path):
    sections = extract_const(html_path, "SECTIONS")
    return validate_sections(sections, html_path)


def validate_sections(sections, path):
    if not isinstance(sections, list) or not all(isinstance(ch, dict) for ch in sections):
        raise ValueError(f"{path}: expected a SECTIONS array of chapters")
    for idx, ch in enumerate(sections):
        cases = ch.get("cases", [])
        if (not isinstance(ch.get("lesson", {}), dict) or not isinstance(cases, list)
                or not all(isinstance(case, dict) for case in cases)):
            raise ValueError(f"{path}: invalid lesson or cases in chapter {idx}")
        if ch.get("year") is not None and type(ch["year"]) not in (str, int, float):
            raise ValueError(f"{path}: expected a year label or number in chapter {idx}")
        for record, fields in ((ch, ("accent",)),
                               (ch.get("lesson", {}), ("title", "tagline", "tags", "short", "notes"))):
            for field in fields:
                if record.get(field) is not None and not isinstance(record[field], str):
                    raise ValueError(f"{path}: expected text for {field} in chapter {idx}")
        for ci, case in enumerate(cases):
            for field in ("title", "subtitle", "img", "notes"):
                if case.get(field) is not None and not isinstance(case[field], str):
                    raise ValueError(f"{path}: expected text for {field} in chapter {idx}, case {ci}")
            if case.get("bullets") is not None and not isinstance(case["bullets"], list):
                raise ValueError(f"{path}: expected a bullet array in chapter {idx}, case {ci}")
    return sections


def load_sections(path):
    if path.suffix.lower() in (".html", ".htm"):
        return extract_sections(path)
    data = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(data, dict) and "cases" in data:
        data = [data]
    elif isinstance(data, dict) and "sections" in data:
        data = data["sections"]
    return validate_sections(data, path)
