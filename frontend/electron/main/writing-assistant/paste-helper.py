import json
import os
import sys
import uuid

import gi

gi.require_version("Gio", "2.0")
from gi.repository import Gio, GLib

BUS = "org.freedesktop.portal.Desktop"
PATH = "/org/freedesktop/portal/desktop"
IFACE = "org.freedesktop.portal.RemoteDesktop"
KEYBOARD = 1
PERSIST_UNTIL_REVOKED = 2
KEY_CONTROL_L = 0xFFE3
KEY_SHIFT_L = 0xFFE1
KEY_V = 0x76
TIMEOUT_SECONDS = 90


class PortalError(Exception):
    pass


def token():
    return "zorai_" + uuid.uuid4().hex


def request_path(connection, handle):
    sender = connection.get_unique_name()[1:].replace(".", "_")
    return f"/org/freedesktop/portal/desktop/request/{sender}/{handle}"


def call_with_response(connection, method, build_args):
    handle = token()
    path = request_path(connection, handle)
    loop = GLib.MainLoop()
    result = {}

    def on_response(_connection, _sender, _path, _iface, _signal, params):
        code, results = params.unpack()
        result["code"] = code
        result["results"] = results
        loop.quit()

    subscription = connection.signal_subscribe(BUS, "org.freedesktop.portal.Request", "Response", path, None, Gio.DBusSignalFlags.NO_MATCH_RULE, on_response)
    GLib.timeout_add_seconds(TIMEOUT_SECONDS, loop.quit)
    try:
        connection.call_sync(BUS, PATH, IFACE, method, build_args(handle), None, Gio.DBusCallFlags.NONE, -1, None)
        loop.run()
    finally:
        connection.signal_unsubscribe(subscription)
    if "code" not in result:
        raise PortalError("GNOME did not answer in time")
    if result["code"] == 1:
        raise PortalError("Pasting into other apps was not allowed")
    if result["code"] != 0:
        raise PortalError("GNOME could not start the paste")
    return result["results"]


def read_token(path):
    try:
        with open(path, "r", encoding="utf-8") as handle:
            return handle.read().strip()
    except OSError:
        return ""


def write_token(path, value):
    if not value:
        return
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(value)


def key(connection, session, keysym, pressed):
    connection.call_sync(BUS, PATH, IFACE, "NotifyKeyboardKeysym", GLib.Variant("(oa{sv}iu)", (session, {}, keysym, 1 if pressed else 0)), None, Gio.DBusCallFlags.NONE, -1, None)


def paste(token_file, with_shift):
    connection = Gio.bus_get_sync(Gio.BusType.SESSION, None)
    created = call_with_response(connection, "CreateSession", lambda handle: GLib.Variant("(a{sv})", ({
        "handle_token": GLib.Variant("s", handle),
        "session_handle_token": GLib.Variant("s", token()),
    },)))
    session = created.get("session_handle")
    if not session:
        raise PortalError("GNOME did not create a session")
    try:
        options = {
            "handle_token": None,
            "types": GLib.Variant("u", KEYBOARD),
            "persist_mode": GLib.Variant("u", PERSIST_UNTIL_REVOKED),
        }
        restore = read_token(token_file)
        if restore:
            options["restore_token"] = GLib.Variant("s", restore)

        def select_args(handle):
            options["handle_token"] = GLib.Variant("s", handle)
            return GLib.Variant("(oa{sv})", (session, options))

        call_with_response(connection, "SelectDevices", select_args)
        started = call_with_response(connection, "Start", lambda handle: GLib.Variant("(osa{sv})", (session, "", {"handle_token": GLib.Variant("s", handle)})))
        write_token(token_file, started.get("restore_token", ""))
        modifiers = [KEY_CONTROL_L] + ([KEY_SHIFT_L] if with_shift else [])
        for keysym in modifiers:
            key(connection, session, keysym, True)
        key(connection, session, KEY_V, True)
        key(connection, session, KEY_V, False)
        for keysym in reversed(modifiers):
            key(connection, session, keysym, False)
    finally:
        try:
            connection.call_sync(BUS, session, "org.freedesktop.portal.Session", "Close", None, None, Gio.DBusCallFlags.NONE, -1, None)
        except GLib.Error:
            pass


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing token file"}))
        return 2
    try:
        paste(sys.argv[1], len(sys.argv) > 2 and sys.argv[2] == "shift")
    except PortalError as error:
        print(json.dumps({"ok": False, "error": str(error)}))
        return 1
    except GLib.Error as error:
        print(json.dumps({"ok": False, "error": error.message}))
        return 1
    print(json.dumps({"ok": True}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
