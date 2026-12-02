"""Export the maintained Intel Terminal publisher list for the Worker build."""

import ast
import json
import sys
from pathlib import Path

source, output = map(Path, sys.argv[1:])
tree = ast.parse(source.read_text(encoding="utf-8"))
definition = next(
    node.value
    for node in tree.body
    if isinstance(node, ast.Assign)
    and any(isinstance(target, ast.Name) and target.id == "SOURCES" for target in node.targets)
)
publishers = ast.literal_eval(definition)
if not publishers or any(len(publisher) != 6 for publisher in publishers):
    raise ValueError("CYBERDASH publisher rows must contain six fields")
output.write_text(json.dumps(publishers), encoding="utf-8")
