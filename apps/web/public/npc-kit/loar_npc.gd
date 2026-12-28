## LOAR NPC for Godot 4. Add it as a child node of your character.
##
## It talks to your relay (loar-npc-relay.mjs), never to LOAR directly: a LOAR
## API key must not be inside an exported game. Call greet() when the player
## walks up and say("...") from your dialogue UI, and connect the signals.
class_name LoarNpc
extends Node

## The character said this. Show it as a subtitle.
signal line(text: String)
## neutral, happy, sad, angry, afraid or surprised.
signal mood_changed(mood: String)
## The character did something you offered in the relay's `actions`.
signal action(name: String, args: Dictionary)
## What the player could say next, when the relay asks for suggestions.
signal suggested(replies: PackedStringArray)
## The player has just taken this quest: id, title, summary, objectives and more.
## Your server reports progress, not the game.
signal quest_started(quest: Dictionary)
signal failed(reason: String)

@export var relay_url := "http://localhost:8787"
## The character's entity ID on LOAR.
@export var character_id := ""
## Optional: your player's login token, checked by the relay's context().
@export var player_token := ""
## Optional: language the character speaks, such as "French" or "pt-BR".
@export var language := ""

@export_group("Voice and mouth")
## An AudioStreamPlayer, AudioStreamPlayer2D or AudioStreamPlayer3D.
@export var voice_player: Node
@export var face: MeshInstance3D
@export var mouth_blend_shape := "jawOpen"
@export_range(0.0, 20.0) var mouth_sensitivity := 5.0

const MAX_HISTORY := 20

var thinking := false
## How open the mouth is, 0 to 1. Read it to move a jaw bone yourself.
var mouth := 0.0

## Raised by forget(), so a cancelled question doesn't take the next answer.
var _turn := 0
var _history: Array[Dictionary] = []
var _http: HTTPRequest
var _bus := ""
var _capture: AudioEffectCapture
var _blend_shape := -1


func _ready() -> void:
	_http = HTTPRequest.new()
	_http.timeout = 300.0
	add_child(_http)
	if face != null:
		_blend_shape = face.find_blend_shape_by_name(mouth_blend_shape)
	if voice_player != null:
		# A bus of its own, so only this voice moves this mouth.
		_bus = "LoarNpc%d" % get_instance_id()
		var index := AudioServer.bus_count
		AudioServer.add_bus(index)
		AudioServer.set_bus_name(index, _bus)
		AudioServer.set_bus_send(index, voice_player.bus)
		_capture = AudioEffectCapture.new()
		AudioServer.add_bus_effect(index, _capture)
		voice_player.bus = _bus


func _exit_tree() -> void:
	var index := AudioServer.get_bus_index(_bus) if _bus != "" else -1
	if index > 0:
		AudioServer.remove_bus(index)


## Say something to the character. Ignored while they are still thinking.
func say(message: String) -> void:
	if not message.strip_edges().is_empty():
		_talk(message.strip_edges())


## Have the character speak first, when the player walks up.
func greet() -> void:
	_talk("")


## Forget this conversation.
func forget() -> void:
	_turn += 1
	_http.cancel_request()
	thinking = false
	_history.clear()
	if voice_player != null:
		voice_player.stop()


func _talk(message: String) -> void:
	if thinking:
		return
	thinking = true
	if voice_player != null:
		voice_player.stop()
	var headers := PackedStringArray(["Content-Type: application/json"])
	if player_token != "":
		headers.append("Authorization: Bearer " + player_token)
	var body := {
		"characterId": character_id,
		"message": message,
		"greet": message.is_empty(),
		"history": _history,
		"language": language,
	}
	var url := relay_url.trim_suffix("/") + "/talk"
	var started := _http.request(url, headers, HTTPClient.METHOD_POST, JSON.stringify(body))
	if started != OK:
		thinking = false
		failed.emit(error_string(started))
		return
	var turn := _turn
	# [result, response code, headers, body]
	var answer: Array = await _http.request_completed
	if turn != _turn:
		return
	thinking = false
	var data: Variant = JSON.parse_string(answer[3].get_string_from_utf8())
	if answer[0] != HTTPRequest.RESULT_SUCCESS or answer[1] != 200 or not data is Dictionary:
		failed.emit(str(data.get("error", "No answer")) if data is Dictionary else "No answer")
		return

	if not message.is_empty():
		_history.append({"who": "visitor", "text": message})
	_history.append({"who": "character", "text": data["reply"]})
	while _history.size() > MAX_HISTORY:
		_history.pop_front()
	mood_changed.emit(data["mood"])
	line.emit(data["reply"])
	if data.get("action") is Dictionary:
		var args := {}
		for arg: Dictionary in data["action"]["args"]:
			args[arg["name"]] = arg["value"]
		action.emit(data["action"]["name"], args)
	if data.get("quest") is Dictionary:
		quest_started.emit(data["quest"])
	suggested.emit(PackedStringArray(data.get("suggestions", [])))
	if voice_player != null and data.get("audio") is Dictionary:
		var stream := AudioStreamMP3.new()
		stream.data = Marshalls.base64_to_raw(data["audio"]["base64"])
		voice_player.stream = stream
		voice_player.play()


func _process(delta: float) -> void:
	var level := 0.0
	if _capture != null:
		var frames := _capture.get_buffer(_capture.get_frames_available())
		if voice_player.playing and not frames.is_empty():
			var sum := 0.0
			for frame in frames:
				sum += frame.x * frame.x
			level = clampf(sqrt(sum / frames.size()) * mouth_sensitivity, 0.0, 1.0)
	mouth = lerpf(mouth, level, 1.0 - exp(-20.0 * delta))
	if _blend_shape >= 0:
		face.set_blend_shape_value(_blend_shape, mouth)
