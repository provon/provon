"""Validation and wire normalization for guard requests."""

from collections.abc import Mapping, Sequence
from typing import Any, Dict, List, NamedTuple, Optional, Tuple

from .errors import ProvonError
from .json import normalize_json
from .types import (
    AgentInfo,
    GuardRequest,
    McpTarget,
    NetworkTarget,
    ProjectInstruction,
    RuntimeInfo,
    SessionRequest,
    ToolCall,
    TranscriptEntry,
    WorkspaceInfo,
)

TOOL_CALL_KINDS = (
    "shell",
    "file_write",
    "network",
    "mcp",
    "terminal_input",
    "permissions",
    "native_tool",
)

ToolCallIdentity = Tuple[str, str, Any]


class PreparedGuardRequest(NamedTuple):
    body: Dict[str, Any]
    tool_call: ToolCallIdentity


def _invalid_request(message: str) -> ProvonError:
    return ProvonError(message, code="invalid_request")


def _optional_string_field(value: Any, path: str) -> Optional[str]:
    if value is None:
        return None
    if not isinstance(value, str):
        raise _invalid_request(f"{path} must be a string.")
    return value


def _optional_bool_field(value: Any, path: str) -> Optional[bool]:
    if value is None:
        return None
    if not isinstance(value, bool):
        raise _invalid_request(f"{path} must be a boolean.")
    return value


def _to_wire_mcp(value: Any) -> Dict[str, Any]:
    if isinstance(value, McpTarget):
        server_value = value.server
        tool = value.tool
        connector = value.connector
    elif isinstance(value, Mapping):
        server_value = value.get("server")
        tool = value.get("tool")
        connector = value.get("connector")
    else:
        raise _invalid_request("toolCall.mcp must be an object.")
    if not isinstance(server_value, str) or not server_value.strip():
        raise _invalid_request("toolCall.mcp.server is required.")
    mcp: Dict[str, Any] = {"server": server_value.strip()}
    tool = _optional_string_field(tool, "toolCall.mcp.tool")
    if tool is not None:
        mcp["tool"] = tool
    connector = _optional_string_field(connector, "toolCall.mcp.connector")
    if connector is not None:
        mcp["connector"] = connector
    return mcp


def _to_wire_network(value: Any) -> Dict[str, Any]:
    if isinstance(value, NetworkTarget):
        host_value = value.host
        protocol = value.protocol
        trigger_call_id = value.trigger_call_id
        port = value.port
    elif isinstance(value, Mapping):
        host_value = value.get("host")
        protocol = value.get("protocol")
        trigger_call_id = value.get("triggerCallId")
        port = value.get("port")
    else:
        raise _invalid_request("toolCall.network must be an object.")
    if not isinstance(host_value, str) or not host_value.strip():
        raise _invalid_request("toolCall.network.host is required.")
    network: Dict[str, Any] = {"host": host_value.strip()}
    protocol = _optional_string_field(protocol, "toolCall.network.protocol")
    if protocol is not None:
        network["protocol"] = protocol
    trigger_call_id = _optional_string_field(trigger_call_id, "toolCall.network.triggerCallId")
    if trigger_call_id is not None:
        network["triggerCallId"] = trigger_call_id
    if port is not None:
        if isinstance(port, bool) or not isinstance(port, int) or port < 1 or port > 65535:
            raise _invalid_request("toolCall.network.port must be an integer 1-65535.")
        network["port"] = port
    return network


def _to_wire_files(value: Any) -> List[str]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence):
        raise _invalid_request("toolCall.files must be an array of strings.")
    files: List[str] = []
    for index, item in enumerate(value):
        if not isinstance(item, str):
            raise _invalid_request(f"toolCall.files[{index}] must be a string.")
        files.append(item)
    return files


def _to_wire_tool_call(value: Any) -> Dict[str, Any]:
    if isinstance(value, ToolCall):
        kind = value.kind
        name = value.name
        arguments = value.arguments
        call_id = value.call_id
        cwd = value.cwd
        justification = value.justification
        arguments_truncated = value.arguments_truncated
        mcp = value.mcp
        network = value.network
        files = value.files
    elif isinstance(value, Mapping):
        kind = value.get("kind")
        name = value.get("name")
        arguments = value.get("arguments")
        call_id = value.get("callId")
        cwd = value.get("cwd")
        justification = value.get("justification")
        arguments_truncated = value.get("argumentsTruncated")
        mcp = value.get("mcp")
        network = value.get("network")
        files = value.get("files")
    else:
        raise _invalid_request("toolCall must be an object.")

    if not isinstance(kind, str) or kind not in TOOL_CALL_KINDS:
        raise _invalid_request("toolCall.kind is invalid.")
    if not isinstance(name, str) or not name.strip():
        raise _invalid_request("toolCall.name is required.")
    tool_call: Dict[str, Any] = {"kind": kind, "name": name.strip()}

    if arguments is None:
        tool_call["arguments"] = {}
    else:
        normalized_arguments = normalize_json(arguments, "toolCall.arguments")
        tool_call["arguments"] = {} if normalized_arguments is None else normalized_arguments

    for key, field_value in (
        ("callId", call_id),
        ("cwd", cwd),
        ("justification", justification),
    ):
        parsed = _optional_string_field(field_value, f"toolCall.{key}")
        if parsed is not None:
            tool_call[key] = parsed
    parsed_truncated = _optional_bool_field(
        arguments_truncated, "toolCall.argumentsTruncated"
    )
    if parsed_truncated is not None:
        tool_call["argumentsTruncated"] = parsed_truncated

    if kind == "mcp":
        if mcp is None:
            raise _invalid_request("toolCall.mcp is required when kind is mcp.")
        tool_call["mcp"] = _to_wire_mcp(mcp)
    elif mcp is not None:
        raise _invalid_request("toolCall.mcp is only valid when kind is mcp.")

    if kind == "network":
        if network is None:
            raise _invalid_request("toolCall.network is required when kind is network.")
        tool_call["network"] = _to_wire_network(network)
    elif network is not None:
        raise _invalid_request("toolCall.network is only valid when kind is network.")

    if files is not None:
        if kind != "file_write":
            raise _invalid_request("toolCall.files is only valid when kind is file_write.")
        tool_call["files"] = _to_wire_files(files)
    return tool_call


def transcript_entry_to_wire(entry: Any) -> Dict[str, Any]:
    """Convert a TranscriptEntry or wire mapping into a wire entry mapping."""
    if isinstance(entry, TranscriptEntry):
        record: Dict[str, Any] = {"kind": entry.kind}
        if entry.id is not None:
            record["id"] = entry.id
        if entry.source is not None:
            record["source"] = entry.source
        if entry.text is not None:
            record["text"] = entry.text
        if entry.name is not None:
            record["name"] = entry.name
        if entry.call_id is not None:
            record["callId"] = entry.call_id
        if entry.arguments is not None:
            record["arguments"] = entry.arguments
        if entry.is_error is not None:
            record["isError"] = entry.is_error
        return record
    if isinstance(entry, Mapping):
        return dict(entry)
    raise _invalid_request("delta entries must be objects.")


def _to_wire_runtime(value: Any) -> Dict[str, Any]:
    if isinstance(value, RuntimeInfo):
        result: Dict[str, Any] = {}
        exceptions = {
            "sandboxMode": value.sandbox_mode,
            "approvalPolicy": value.approval_policy,
            "network": value.network,
        }
        for key, item in exceptions.items():
            if item is not None:
                result[key] = item
        return result
    if isinstance(value, Mapping):
        return dict(value)
    raise _invalid_request("runtime must be an object.")


def _to_wire_agent(value: Any) -> Dict[str, Any]:
    if isinstance(value, AgentInfo):
        result: Dict[str, Any] = {}
        fields = (
            ("origin", value.origin),
            ("delegationDepth", value.delegation_depth),
            ("agentName", value.agent_name),
            ("agentId", value.agent_id),
            ("rootSessionId", value.root_session_id),
            ("parentSessionId", value.parent_session_id),
        )
        for key, item in fields:
            if item is not None:
                result[key] = item
        return result
    if isinstance(value, Mapping):
        return dict(value)
    raise _invalid_request("agent must be an object.")


def _to_wire_workspace(value: Any) -> Dict[str, Any]:
    if isinstance(value, WorkspaceInfo):
        result: Dict[str, Any] = {"cwd": value.cwd}
        if value.git_branch is not None:
            result["gitBranch"] = value.git_branch
        if value.git_head is not None:
            result["gitHead"] = value.git_head
        return result
    if isinstance(value, Mapping):
        return dict(value)
    raise _invalid_request("workspace must be an object.")


def _to_wire_instructions(value: Any) -> List[Dict[str, Any]]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence):
        raise _invalid_request("projectInstructions must be an array.")
    instructions: List[Dict[str, Any]] = []
    for item in value:
        if isinstance(item, ProjectInstruction):
            instructions.append({"path": item.path, "text": item.text})
        elif isinstance(item, Mapping):
            instructions.append(dict(item))
        else:
            raise _invalid_request("projectInstructions entries must be objects.")
    return instructions


def _to_wire_delta(delta: Any) -> List[Dict[str, Any]]:
    if isinstance(delta, (str, bytes, Mapping)) or not isinstance(delta, Sequence):
        raise _invalid_request("delta must be an array.")
    return [transcript_entry_to_wire(entry) for entry in delta]


def _string_sequence(value: Any, path: str) -> List[str]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence):
        raise _invalid_request(f"{path} must be an array of strings.")
    result: List[str] = []
    for index, item in enumerate(value):
        if not isinstance(item, str):
            raise _invalid_request(f"{path}[{index}] must be a string.")
        result.append(item)
    return result


def _tool_call_identity(tool_call: Any) -> ToolCallIdentity:
    if not isinstance(tool_call, Mapping):
        raise _invalid_request("toolCall must be an object.")
    kind = tool_call.get("kind")
    if not isinstance(kind, str) or not kind:
        raise _invalid_request("toolCall.kind is required.")
    name = tool_call.get("name")
    if not isinstance(name, str) or not name.strip():
        raise _invalid_request("toolCall.name is required.")
    arguments = tool_call.get("arguments")
    if arguments is None:
        arguments = {}
    return kind, name.strip(), arguments


def _build_body(
    *,
    conversation_id: Any,
    tool_call: Any,
    delta: Any,
    cursor: Any,
    source: Any,
    retained_user_instructions: Any,
    is_compacted: Any,
    runtime: Any,
    agent: Any,
    workspace: Any,
    project_instructions: Any,
) -> PreparedGuardRequest:
    if not isinstance(conversation_id, str) or len(conversation_id) == 0:
        raise _invalid_request("conversationId is required.")
    body: Dict[str, Any] = {
        "conversationId": conversation_id,
        "toolCall": _to_wire_tool_call(tool_call),
    }
    if delta is not None:
        body["delta"] = _to_wire_delta(delta)
    if cursor is not None:
        parsed_cursor = _optional_string_field(cursor, "cursor")
        if parsed_cursor is not None:
            body["cursor"] = parsed_cursor
    if source is not None:
        parsed_source = _optional_string_field(source, "source")
        if parsed_source is not None:
            body["source"] = parsed_source
    if retained_user_instructions is not None:
        body["retainedUserInstructions"] = _string_sequence(
            retained_user_instructions, "retainedUserInstructions"
        )
    if is_compacted is not None:
        parsed_compacted = _optional_bool_field(is_compacted, "isCompacted")
        if parsed_compacted is not None:
            body["isCompacted"] = parsed_compacted
    if runtime is not None:
        body["runtime"] = _to_wire_runtime(runtime)
    if agent is not None:
        body["agent"] = _to_wire_agent(agent)
    if workspace is not None:
        body["workspace"] = _to_wire_workspace(workspace)
    if project_instructions is not None:
        body["projectInstructions"] = _to_wire_instructions(project_instructions)

    normalized = normalize_json(body, "Guard request")
    if not isinstance(normalized, Mapping):
        raise _invalid_request("Guard request must be a JSON object.")
    normalized_body = dict(normalized)
    identity = _tool_call_identity(normalized_body.get("toolCall"))
    return PreparedGuardRequest(body=normalized_body, tool_call=identity)


def prepare_guard_request(request: Any) -> PreparedGuardRequest:
    """Validate a GuardRequest and return its wire body plus action identity."""
    if not isinstance(request, GuardRequest):
        raise _invalid_request("Guard request must be an object.")
    return _build_body(
        conversation_id=request.conversation_id,
        tool_call=request.tool_call,
        delta=request.delta,
        cursor=request.cursor,
        source=request.source,
        retained_user_instructions=request.retained_user_instructions,
        is_compacted=request.is_compacted,
        runtime=request.runtime,
        agent=request.agent,
        workspace=request.workspace,
        project_instructions=request.project_instructions,
    )


def build_session_request_body(
    request: SessionRequest,
    *,
    conversation_id: str,
    delta: List[Dict[str, Any]],
    cursor: Optional[str],
    source: Any,
    retained_user_instructions: List[str],
    is_compacted: bool,
    runtime: Any,
    agent: Any,
    workspace: Any,
    project_instructions: Any,
) -> PreparedGuardRequest:
    """Build one session turn using the session-owned state fields."""
    return _build_body(
        conversation_id=conversation_id,
        tool_call=request.tool_call,
        delta=delta,
        cursor=cursor,
        source=source,
        retained_user_instructions=retained_user_instructions,
        is_compacted=is_compacted,
        runtime=runtime,
        agent=agent,
        workspace=workspace,
        project_instructions=project_instructions,
    )


def prepare_guard_envelope(envelope: Any) -> PreparedGuardRequest:
    """Validate an already assembled JSON envelope."""
    if not isinstance(envelope, Mapping):
        raise _invalid_request("Guard envelope must be a JSON object.")
    normalized = normalize_json(envelope, "Guard envelope")
    if not isinstance(normalized, Mapping):
        raise _invalid_request("Guard envelope must be a JSON object.")
    body = dict(normalized)
    if "toolCall" not in body or not isinstance(body["toolCall"], Mapping):
        raise _invalid_request("envelope.toolCall must be an object.")
    identity = _tool_call_identity(body["toolCall"])
    return PreparedGuardRequest(body=body, tool_call=identity)
