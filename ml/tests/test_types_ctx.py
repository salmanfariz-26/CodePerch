"""Type extraction and affinity hashing used by the 3.8 experiment (ml/pipeline/train_v38.py)."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pipeline"))

from affinity import hashed, shape  # noqa: E402
from types_ctx import compat, java_arg_type, java_param_types, literal_type, norm_type, python_arg_type, python_param_types  # noqa: E402


def test_norm_type():
    assert norm_type("final Integer") == "int"
    assert norm_type("long") == "int"
    assert norm_type("java.util.List<String>") == "list"
    assert norm_type("String[]") == "list"
    assert norm_type("T") == "any"
    assert norm_type("@Nullable PsiElement") == "psielement"
    assert norm_type("") == ""


def test_literal_type():
    assert [literal_type(x) for x in ("42", "42L", "3.5f", '"a"', "'c'", "true", "null", "new ArrayList<>()", "x")] == \
        ["int", "int", "float", "str", "char", "bool", "null", "list", ""]


def test_compat():
    assert compat("int", "int") == 1
    assert compat("float", "int") == 1
    assert compat("str", "int") == -1
    assert compat("psielement", "int") == 0
    assert compat("int", "null") == 0
    assert compat("", "int") == 0


def test_java_types():
    src = "class A {\n  void move(int dx, String label) {}\n  void run() {\n    int step = 3;\n    String name = \"n\";\n    move(step, name);\n  }\n}\n"
    assert java_param_types(src)[("move", 2)] == ("int", "str")
    assert java_arg_type(src, 6, "step") == "int"
    assert java_arg_type(src, 6, "name") == "str"
    assert java_arg_type(src, 6, "7") == "int"
    assert java_arg_type(src, 6, "unknown") == ""


def test_python_types():
    src = "def area(width: int, label: str):\n    pass\n\nclass B:\n    def go(self, a: float, b):\n        pass\n\ncount = 3\narea(count, 'x')\n"
    assert python_param_types(src)["area"] == ("int", "str")
    assert python_param_types(src)["self.go"] == ("float", "")
    assert python_arg_type(src, 9, "count") == "int"


def test_affinity_is_antisymmetric():
    a = hashed("expected", "actual", "EXPECTED_NAME", "result", "assertEquals")
    b = hashed("expected", "actual", "result", "EXPECTED_NAME", "assertEquals")
    assert a and {k: -v for k, v in a.items()} == b


def test_shape():
    assert [shape(x) for x in ("1", '"s"', "None", "new X()", "f(x)", "MAX_SIZE", "a.b", "a", "a + b")] == \
        ["#num", "#str", "#null", "#new", "#call", "#const", "#member", "#name", "#expr"]
