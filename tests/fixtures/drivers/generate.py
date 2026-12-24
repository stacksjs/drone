"""Optional development-only fixture generator: pymavlink==2.4.50, common v2 dialect."""
import json
import struct
from pathlib import Path
from pymavlink.dialects.v20 import common as m

fixtures = {}
def add(name, msg, system=245, component=191, signed=False):
    link = m.MAVLink(None, srcSystem=system, srcComponent=component)
    link.seq = 11
    if signed:
        link.signing.secret_key = bytes(range(32))
        link.signing.link_id = 7
        link.signing.timestamp = 1000000
        link.signing.sign_outgoing = True
    fixtures[name] = msg.pack(link).hex()

add('command', m.MAVLink_command_long_message(1, 1, 511, 0, 32, 200000, 0, 0, 0, 0, 0))
add('home', m.MAVLink_command_int_message(1, 1, 0, 179, 0, 0, 0, 0, 0, 0, 473977418, 85455938, 488.25))
add('reposition', m.MAVLink_command_int_message(1, 1, 3, 192, 0, 0, -1, 1, 0, float('nan'), -353632621, 1491652374, 12.5))
add('pointAt', m.MAVLink_command_int_message(1, 1, 10, 195, 0, 0, 0, 0, 0, 0, -353632621, -1491652374, 2))
add('ack', m.MAVLink_command_ack_message(511, 0, 100, 0, 245, 191), 1, 1)
add('progress', m.MAVLink_command_ack_message(511, 5, 20, 0, 245, 191), 1, 1)
add('read', m.MAVLink_param_request_read_message(1, 1, b'TEST_INT', -1))
add('readIndex', m.MAVLink_param_request_read_message(1, 1, b'', 7))
add('listParameters', m.MAVLink_param_request_list_message(1, 1))
add('setCast', m.MAVLink_param_set_message(1, 1, b'TEST_INT', 42, 6))
add('setBytes', m.MAVLink_param_set_message(1, 1, b'TEST_INT', struct.unpack('<f', struct.pack('<i', 42))[0], 6))
add('valueCast', m.MAVLink_param_value_message(b'TEST_INT', 42, 6, 2, 0), 1, 1)
add('valueBytes', m.MAVLink_param_value_message(b'TEST_INT', struct.unpack('<f', struct.pack('<i', 42))[0], 6, 2, 0), 1, 1)
add('list', m.MAVLink_mission_request_list_message(1, 1, 0))
add('count', m.MAVLink_mission_count_message(1, 1, 2, 0))
add('request', m.MAVLink_mission_request_int_message(1, 1, 0, 0))
add('item', m.MAVLink_mission_item_int_message(1, 1, 0, 6, 16, 1, 1, 0, 2, 0, 90, 10000, 20000, 10, 0))
add('fenceCount', m.MAVLink_mission_count_message(1, 1, 5, 1))
add('fenceVertex', m.MAVLink_mission_item_int_message(1, 1, 1, 5, 5001, 0, 1, 4, 0, 0, 0, 473977418, 85455938, 0, 1))
add('fenceCircle', m.MAVLink_mission_item_int_message(1, 1, 4, 5, 5004, 0, 1, 12.5, 0, 0, 0, -353632621, 1491652374, 0, 1))
add('rallyRequest', m.MAVLink_mission_request_int_message(1, 1, 0, 2))
add('rallyPoint', m.MAVLink_mission_item_int_message(1, 1, 0, 6, 5100, 0, 1, 0, 0, 0, 0, 473977418, 85455938, 30, 2))
add('rallyAck', m.MAVLink_mission_ack_message(1, 1, 0, 2))
# ArduPilot answers with a float frame, no autocontinue and whole-metre altitude.
add('storedVertex', m.MAVLink_mission_item_int_message(245, 191, 1, 0, 5001, 0, 0, 4, 0, 0, 0, 473977418, 85455938, 0, 1), 1, 1)
add('storedRally', m.MAVLink_mission_item_int_message(245, 191, 0, 3, 5100, 0, 0, 0, 0, 0, 0, 473977418, 85455938, 30, 2), 1, 1)
add('takeoff', m.MAVLink_mission_item_int_message(1, 1, 1, 6, 22, 0, 1, 0, 0, 0, float('nan'), 473977418, 85455938, 10, 0))
add('hold', m.MAVLink_mission_item_int_message(1, 1, 2, 5, 19, 0, 1, 15, 0, 0, 0, 473977418, 85455938, 500, 0))
add('speed', m.MAVLink_mission_item_int_message(1, 1, 3, 2, 178, 0, 1, 1, 2.5, -1, 0, 0, 0, 0, 0))
add('delay', m.MAVLink_mission_item_int_message(1, 1, 4, 2, 93, 0, 1, 5, -1, -1, -1, 0, 0, 0, 0))
add('land', m.MAVLink_mission_item_int_message(1, 1, 5, 6, 21, 0, 1, 0, 0, 0, float('nan'), 473977418, 85455938, 0, 0))
add('returnHome', m.MAVLink_mission_item_int_message(1, 1, 6, 2, 20, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0))
add('turns', m.MAVLink_mission_item_int_message(1, 1, 7, 6, 18, 0, 1, 3, 0, -20, 0, 473977418, 85455938, 10, 0))
add('terrain', m.MAVLink_mission_item_int_message(1, 1, 8, 11, 19, 0, 1, 15, 0, 0, 0, 473977418, 85455938, 25, 0))
add('lookAt', m.MAVLink_mission_item_int_message(1, 1, 9, 6, 195, 0, 1, 0, 0, 0, 0, 473977418, 85455938, 0, 0))
add('lookAhead', m.MAVLink_mission_item_int_message(1, 1, 10, 2, 197, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0))
add('jump', m.MAVLink_mission_item_int_message(1, 1, 11, 2, 177, 0, 1, 2, 3, 0, 0, 0, 0, 0, 0))
add('photoDistance', m.MAVLink_mission_item_int_message(1, 1, 12, 2, 206, 0, 1, 7.5, 0, 1, 0, 0, 0, 0, 0))
add('photos', m.MAVLink_mission_item_int_message(1, 1, 13, 2, 2000, 0, 1, 0, 2, 5, 0, 0, 0, 0, 0))
add('photo', m.MAVLink_mission_item_int_message(1, 1, 14, 2, 2000, 0, 1, 0, 0, 1, 4, 0, 0, 0, 0))
add('logList', m.MAVLink_log_request_list_message(1, 1, 0, 0xffff))
add('logEntry', m.MAVLink_log_entry_message(2, 3, 3, 1700000000, 123456), 1, 1)
add('logRequest', m.MAVLink_log_request_data_message(1, 1, 2, 180, 90))
add('logData', m.MAVLink_log_data_message(2, 180, 3, [7, 8, 9] + [0] * 87), 1, 1)
add('logEnd', m.MAVLink_log_request_end_message(1, 1))
def file_payload(sequence, session, opcode, data=b'', size=None, request=0, offset=0):
    head = struct.pack('<HBBBBBBI', sequence, session, opcode, len(data) if size is None else size, request, 0, 0, offset)
    return list((head + data).ljust(251, b'\0'))
add('fileList', m.MAVLink_file_transfer_protocol_message(0, 1, 1, file_payload(7, 0, 3, b'/APM/LOGS', offset=2)))
add('fileRead', m.MAVLink_file_transfer_protocol_message(0, 1, 1, file_payload(65535, 1, 5, size=239, offset=478)))
add('fileEntries', m.MAVLink_file_transfer_protocol_message(0, 245, 191, file_payload(8, 0, 128, b'Dscripts\0Fnotes.txt\t1234\0S\0', request=3, offset=2)), 1, 1)
add('fileRefused', m.MAVLink_file_transfer_protocol_message(0, 245, 191, file_payload(0, 1, 129, b'\x06', request=5, offset=478)), 1, 1)
add('setupSigning', m.MAVLink_setup_signing_message(1, 1, bytes(range(32)), 1000000))
add('clockRequest', m.MAVLink_timesync_message(0, 1234567890123))
add('clockReply', m.MAVLink_timesync_message(5000000000, 1234567890123), 1, 1)
add('missionAck', m.MAVLink_mission_ack_message(1, 1, 0, 0))
add('current', m.MAVLink_mission_current_message(1, 2, 3, 1), 1, 1)
add('setCurrent', m.MAVLink_mission_set_current_message(1, 1, 258))
add('reached', m.MAVLink_mission_item_reached_message(258), 1, 1)
add('homePosition', m.MAVLink_home_position_message(473977418, 85455938, 488250, 0, 0, 0, [1, 0, 0, 0], 0, 0, 0, 5), 1, 1)
add('interval', m.MAVLink_message_interval_message(32, 200000), 1, 1)
add('intervalOff', m.MAVLink_message_interval_message(32, -1), 1, 1)
add('version', m.MAVLink_autopilot_version_message(8192 | 4 | 16, 0x010f0000, 0, 0, 1, [0]*8, [0]*8, [0]*8, 0, 0, 123, [0]*18), 1, 1)
heartbeat = m.MAVLink_heartbeat_message(2, 12, 129, 6 << 16, 4, 3)
add('signedHeartbeat', heartbeat, 1, 1, signed=True)
Path(__file__).with_name('wire.json').write_text(json.dumps({'generator': 'pymavlink 2.4.50 common v2, sequence 11', 'testSigningKey': 'bytes 0..31, public test vector only', 'packets': fixtures}, indent=2)+'\n')
