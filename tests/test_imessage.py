"""optional-skills/imessage/scripts/imessage against a synthetic chat.db and Contacts database."""
from __future__ import annotations

import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[1] / "optional-skills" / "imessage" / "scripts" / "imessage"
APPLE_EPOCH_UNIX = 978307200


def apple(moment: datetime) -> int:
    return int((moment.timestamp() - APPLE_EPOCH_UNIX) * 1e9)


def typedstream(text: str) -> bytes:
    """attributedBody as Messages writes it: NSString, then '+', then a length prefix and UTF-8."""
    data = text.encode()
    length = bytes([len(data)]) if len(data) < 0x81 else b"\x81" + len(data).to_bytes(2, "little")
    return b"\x04\x0bstreamtyped\x81\xe8\x03\x84\x01@\x84\x84\x84\x08NSString\x01\x94\x84\x01+" + length + data + b"\x86\x84"


class IMessageTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.scratch = tempfile.TemporaryDirectory()
        root = Path(cls.scratch.name)
        cls.db = root / "chat.db"
        cls.contacts = root / "AddressBook"
        (cls.contacts / "Sources" / "A").mkdir(parents=True)
        now = datetime.now()
        cls.now = now

        conn = sqlite3.connect(cls.db)
        conn.executescript("""
            CREATE TABLE handle (ROWID INTEGER PRIMARY KEY, id TEXT, service TEXT);
            CREATE TABLE chat (ROWID INTEGER PRIMARY KEY, chat_identifier TEXT, display_name TEXT, style INTEGER, service_name TEXT);
            CREATE TABLE chat_handle_join (chat_id INTEGER, handle_id INTEGER);
            CREATE TABLE message (ROWID INTEGER PRIMARY KEY, guid TEXT, text TEXT, attributedBody BLOB, date INTEGER,
                is_from_me INTEGER, is_read INTEGER, service TEXT, item_type INTEGER DEFAULT 0, handle_id INTEGER,
                cache_has_attachments INTEGER DEFAULT 0, balloon_bundle_id TEXT, date_edited INTEGER DEFAULT 0,
                date_retracted INTEGER DEFAULT 0, reply_to_guid TEXT, associated_message_type INTEGER DEFAULT 0);
            CREATE TABLE chat_message_join (chat_id INTEGER, message_id INTEGER, message_date INTEGER);
            CREATE TABLE attachment (ROWID INTEGER PRIMARY KEY, filename TEXT, mime_type TEXT, transfer_name TEXT);
            CREATE TABLE message_attachment_join (message_id INTEGER, attachment_id INTEGER);
        """)
        conn.executemany("INSERT INTO handle VALUES (?, ?, ?)", [
            (1, "+447700900001", "iMessage"), (2, "+447700900001", "SMS"), (3, "bob@example.com", "iMessage"),
            (4, "+15550001111", "iMessage"),
        ])
        conn.executemany("INSERT INTO chat VALUES (?, ?, ?, ?, ?)", [
            (10, "+447700900001", None, 45, "iMessage"), (11, "+447700900001", None, 45, "SMS"),
            (12, "chat123", "Ski trip", 43, "iMessage"), (13, "+15550001111", None, 45, "iMessage"),
        ])
        conn.executemany("INSERT INTO chat_handle_join VALUES (?, ?)", [(10, 1), (11, 2), (12, 1), (12, 3), (13, 4)])
        long_text = "x" * 700
        rows = [
            # id, chat, text, attributedBody, minutes ago, from_me, read, handle, extra
            (99, 13, "hello from Alicia", None, 60 * 24 * 50, 0, 1, 4, {}),
            (100, 11, "old sms about the boat", None, 60 * 24 * 40, 0, 1, 2, {}),
            (101, 10, None, typedstream("Dinner at 8?"), 120, 0, 1, 1, {}),
            (102, 10, None, typedstream("Sounds good, see you at dinner"), 110, 1, 1, 0, {}),
            (103, 10, "Loved “Dinner at 8?”", None, 109, 0, 1, 1, {"associated_message_type": 2000}),
            (104, 12, "Who booked the chalet?", None, 60, 0, 1, 3, {}),
            (105, 12, "\ufffc", None, 50, 0, 0, 1, {"cache_has_attachments": 1}),
            (106, 12, long_text, None, 40, 0, 0, 3, {}),
            (107, 12, "\ufffd", None, 30, 1, 1, 0, {"balloon_bundle_id": "com.apple.messages.MSMessageExtensionBalloonPlugin:0000:com.apple.findmy.FindMyMessagesApp"}),
        ]
        for message_id, chat_id, text, body, minutes, from_me, read, handle, extra in rows:
            date = apple(now - timedelta(minutes=minutes))
            conn.execute(
                "INSERT INTO message (ROWID, guid, text, attributedBody, date, is_from_me, is_read, service, handle_id,"
                " cache_has_attachments, balloon_bundle_id, associated_message_type) VALUES (?, ?, ?, ?, ?, ?, ?, 'iMessage', ?, ?, ?, ?)",
                (message_id, f"g{message_id}", text, body, date, from_me, read, handle, extra.get("cache_has_attachments", 0),
                 extra.get("balloon_bundle_id"), extra.get("associated_message_type", 0)),
            )
            conn.execute("INSERT INTO chat_message_join VALUES (?, ?, ?)", (chat_id, message_id, date))
        conn.executemany("INSERT INTO attachment VALUES (?, ?, ?, ?)", [
            (1, "~/Library/Messages/Attachments/aa/chalet.jpg", "image/jpeg", "chalet.jpg"),
            (2, "/tmp/x.pluginPayloadAttachment", None, "x.pluginPayloadAttachment"),
        ])
        conn.executemany("INSERT INTO message_attachment_join VALUES (?, ?)", [(105, 1), (105, 2)])
        conn.commit()
        conn.close()

        book = sqlite3.connect(cls.contacts / "Sources" / "A" / "AddressBook-v22.abcddb")
        book.executescript("""
            CREATE TABLE ZABCDRECORD (Z_PK INTEGER PRIMARY KEY, ZFIRSTNAME TEXT, ZLASTNAME TEXT, ZORGANIZATION TEXT, ZNICKNAME TEXT);
            CREATE TABLE ZABCDPHONENUMBER (ZOWNER INTEGER, ZFULLNUMBER TEXT);
            CREATE TABLE ZABCDEMAILADDRESS (ZOWNER INTEGER, ZADDRESS TEXT);
            INSERT INTO ZABCDRECORD VALUES (1, 'Alice', 'Martin', NULL, NULL), (2, 'Bob', NULL, NULL, NULL), (3, 'Alicia', 'Keys', NULL, NULL);
            INSERT INTO ZABCDPHONENUMBER VALUES (1, '07700 900001'), (3, '+1 (555) 000-1111');
            INSERT INTO ZABCDEMAILADDRESS VALUES (2, 'Bob@Example.com');
        """)
        book.commit()
        book.close()

    @classmethod
    def tearDownClass(cls) -> None:
        cls.scratch.cleanup()

    def run_cli(self, *args: str, db: Path | None = None) -> subprocess.CompletedProcess:
        env = dict(os.environ, IMESSAGE_DB=str(db or self.db), IMESSAGE_CONTACTS_DIR=str(self.contacts))
        return subprocess.run([sys.executable, str(SCRIPT), *args], capture_output=True, text=True, env=env)

    def json_cli(self, *args: str):
        result = self.run_cli(*args, "--json")
        self.assertEqual(result.returncode, 0, result.stderr)
        return json.loads(result.stdout)

    def test_chats_name_people_from_contacts(self) -> None:
        chats = self.json_cli("chats")
        self.assertEqual([chat["chat_id"] for chat in chats], [12, 10, 11, 13])
        self.assertEqual(chats[0]["name"], "Ski trip")
        self.assertTrue(chats[0]["is_group"])
        self.assertEqual(chats[1]["name"], "Alice Martin")
        self.assertEqual([p["name"] for p in chats[0]["participants"]], ["Alice Martin", "Bob"])

    def test_read_by_name_merges_one_persons_chats_and_decodes_attributed_body(self) -> None:
        messages = self.json_cli("read", "Alice", "--limit", "10")
        self.assertEqual([m["message_id"] for m in messages], [100, 101, 102], "tapback 103 hidden; group chat excluded")
        self.assertEqual(messages[1]["text"], "Dinner at 8?")
        self.assertEqual(messages[1]["sender"], "Alice Martin")
        self.assertEqual(messages[2]["sender"], "me")
        self.assertEqual(self.json_cli("read", "07700 900001", "--limit", "10"), messages, "a phone number finds the same chats")

    def test_search_filters_and_context(self) -> None:
        hits = self.json_cli("search", "DINNER")
        self.assertEqual([m["message_id"] for m in hits], [102, 101], "case-insensitive, newest first")
        self.assertEqual([m["message_id"] for m in self.json_cli("search", "dinner", "--from", "me")], [102])
        self.assertEqual([m["message_id"] for m in self.json_cli("search", "dinner", "--from", "Alice")], [101])
        self.assertEqual(self.json_cli("search", "boat", "--since", "7d"), [])
        self.assertEqual([m["message_id"] for m in self.json_cli("read", "--around", "102", "--limit", "3")], [101, 102], "only the hit's own chat")
        plain = self.run_cli("search", "chalet")
        self.assertIn("Ski trip #12 | Bob: Who booked the chalet? (message 104)", plain.stdout)

    def test_ambiguous_name_lists_chats(self) -> None:
        result = self.run_cli("read", "Bob")
        self.assertEqual(result.returncode, 0, "Bob's only chat is the group")
        self.assertEqual([m["message_id"] for m in self.json_cli("read", "Alice")][:1], [100], "one person's chats, not her groups")
        result = self.run_cli("read", "Ali")
        self.assertEqual(result.returncode, 1)
        self.assertIn("matches several chats", result.stderr)
        self.assertIn("13: Alicia Keys", result.stderr)

    def test_unread_attachments_long_text_and_app_messages(self) -> None:
        unread = self.json_cli("unread")
        self.assertEqual([m["message_id"] for m in unread], [105, 106])
        self.assertIsNone(unread[0]["text"], "attachment placeholder dropped")
        self.assertEqual(unread[0]["attachments"], [{"name": "chalet.jpg", "mime_type": "image/jpeg",
                                                     "path": str(Path.home() / "Library/Messages/Attachments/aa/chalet.jpg")}])
        plain = self.run_cli("read", "12").stdout
        self.assertIn("more characters; add --full", plain)
        self.assertIn("me: [iMessage app: FindMyMessagesApp]", plain)
        self.assertIn("x" * 700, self.run_cli("read", "12", "--full").stdout)
        activity = self.json_cli("activity", "--since", "24h")
        self.assertEqual([(a["chat_id"], a["received"], a["sent"], a["unread"]) for a in activity], [(12, 3, 1, 2), (10, 1, 1, 0)])

    def test_unreadable_database_explains_full_disk_access(self) -> None:
        result = self.run_cli("doctor", db=Path(self.scratch.name) / "missing.db")
        self.assertEqual(result.returncode, 2)
        self.assertIn("Full Disk Access", result.stderr)
        self.assertIn("Privacy_AllFiles", result.stderr)
        self.assertIn("Messages: 9 messages", self.run_cli("doctor").stdout)

    def test_database_opened_read_only(self) -> None:
        before = self.db.read_bytes()
        self.json_cli("search", "dinner")
        self.assertEqual(self.db.read_bytes(), before)

    def test_draft_dry_run_never_opens_or_sends(self) -> None:
        result = self.run_cli("draft", "--to", "+44 7700 900001", "--text", "Late & sorry? £5", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sms:+447700900001&body=Late%20%26%20sorry%3F%20%C2%A35", result.stdout)
        self.assertIn("Nothing was opened or sent.", result.stdout)
        refused = self.run_cli("draft", "--to", "Alice", "--text", "hi", "--dry-run")
        self.assertEqual(refused.returncode, 1, "a name is not a recipient")
        commands = self.run_cli("--help").stdout.split("{", 1)[1].split("}", 1)[0].split(",")
        self.assertEqual(commands, ["doctor", "chats", "read", "search", "recent", "unread", "activity", "draft"], "no send command")


if __name__ == "__main__":
    unittest.main()
