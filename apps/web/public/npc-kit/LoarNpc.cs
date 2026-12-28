// LOAR NPC for Unity 2021.3+. Put it on your character with an AudioSource.
//
// It talks to your relay (loar-npc-relay.mjs), never to LOAR directly: a LOAR
// API key must not be inside a game build. Call Say("...") from your dialogue
// UI, and connect OnLine (subtitles) and OnMood (animation) in the Inspector.
//
// To let players talk, call StartListening() when they press a key and
// StopListening() when they let go. On iOS and Android, ask for the microphone
// permission first. The relay's API key needs `generation.audio` for this.
//
// Not for WebGL builds, which can't play sound from a file: use loar-npc.js.
using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text;
using UnityEngine;
using UnityEngine.Events;
using UnityEngine.Networking;

[RequireComponent(typeof(AudioSource))]
public class LoarNpc : MonoBehaviour
{
    [Serializable] public class TextEvent : UnityEvent<string> { }
    [Serializable] public class Arg { public string name; public string value; }
    [Serializable] public class ChosenAction { public string name; public Arg[] args; }
    [Serializable] public class ActionEvent : UnityEvent<ChosenAction> { }
    [Serializable] public class Objective { public string type; public string description; public int count; public int done; }
    [Serializable] public class Quest { public string id; public string title; public string summary; public string reward; public Objective[] objectives; }
    [Serializable] public class QuestEvent : UnityEvent<Quest> { }
    [Serializable] public class ListEvent : UnityEvent<string[]> { }

    [Header("Your relay")]
    public string relayUrl = "http://localhost:8787";
    [Tooltip("The character's entity ID on LOAR")]
    public string characterId;
    [Tooltip("Optional: your player's login token, checked by the relay's context()")]
    public string playerToken;
    [Tooltip("Optional: language the character speaks, such as French or pt-BR")]
    public string language;

    [Tooltip("Optional: name of the microphone to use. Default: the system's")]
    public string microphoneName;

    [Header("Mouth (use one)")]
    public SkinnedMeshRenderer face;
    [Tooltip("Blend shape to open, such as jawOpen")]
    public string mouthBlendShape = "jawOpen";
    public Transform jawBone;
    public Vector3 jawOpenAngles = new Vector3(15f, 0f, 0f);
    [Range(0f, 20f)] public float mouthSensitivity = 5f;

    [Header("Events")]
    public TextEvent OnLine = new TextEvent();
    [Tooltip("neutral, happy, sad, angry, afraid or surprised")]
    public TextEvent OnMood = new TextEvent();
    [Tooltip("The character did something you offered in the relay's actions")]
    public ActionEvent OnAction = new ActionEvent();
    [Tooltip("What the player could say next, when the relay asks for suggestions")]
    public ListEvent OnSuggestions = new ListEvent();
    [Tooltip("The player has just taken this quest. Your server reports progress, not the game")]
    public QuestEvent OnQuest = new QuestEvent();
    [Tooltip("What the player said into the microphone, just before the character is told")]
    public TextEvent OnHeard = new TextEvent();
    public TextEvent OnFailed = new TextEvent();

    public bool Thinking { get; private set; }

    [Serializable] class Line { public string who; public string text; }
    [Serializable] class Ask { public string characterId; public string message; public bool greet; public string language; public List<Line> history; }
    [Serializable] class Sound { public string contentType; public string base64; }
    [Serializable] class Recording { public string audio; public string mimeType; }
    [Serializable] class Heard { public string text; }
    [Serializable] class Answer { public string reply; public string mood; public ChosenAction action; public Quest quest; public string[] suggestions; public Sound audio; }

    readonly List<Line> history = new List<Line>();
    readonly float[] samples = new float[512];
    AudioSource voice;
    int blendShape = -1;
    float open;

    void Awake()
    {
        voice = GetComponent<AudioSource>();
        if (face != null) blendShape = face.sharedMesh.GetBlendShapeIndex(mouthBlendShape);
    }

    /// <summary>Say something to the character. Ignored while they are still thinking.</summary>
    public void Say(string message)
    {
        if (Thinking || string.IsNullOrWhiteSpace(message)) return;
        StartCoroutine(Talk(message.Trim()));
    }

    /// <summary>Have the character speak first, when the player walks up.</summary>
    public void Greet()
    {
        if (Thinking) return;
        StartCoroutine(Talk(null));
    }

    /// <summary>Forget the conversation.</summary>
    public void Forget()
    {
        StopAllCoroutines();
        StopMicrophone();
        Thinking = false;
        voice.Stop();
        history.Clear();
    }

    void OnDisable()
    {
        // Unity stops the coroutine, so the flag has to be cleared here.
        Thinking = false;
        StopMicrophone();
    }

    IEnumerator Talk(string message)
    {
        Thinking = true;
        voice.Stop();
        var ask = new Ask { characterId = characterId, message = message, greet = message == null, language = language, history = history };
        using (var req = Post("/talk", ask))
        {
            yield return req.SendWebRequest();
            Thinking = false;

            if (req.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning("LoarNpc: " + req.error + " " + req.downloadHandler.text);
                OnFailed.Invoke(req.error);
                yield break;
            }

            var answer = JsonUtility.FromJson<Answer>(req.downloadHandler.text);
            if (message != null) history.Add(new Line { who = "visitor", text = message });
            history.Add(new Line { who = "character", text = answer.reply });
            if (history.Count > 20) history.RemoveRange(0, history.Count - 20);
            OnMood.Invoke(answer.mood);
            OnLine.Invoke(answer.reply);
            // JsonUtility turns null into an empty object, so look at the name.
            if (answer.action != null && !string.IsNullOrEmpty(answer.action.name)) OnAction.Invoke(answer.action);
            if (answer.quest != null && !string.IsNullOrEmpty(answer.quest.id)) OnQuest.Invoke(answer.quest);
            OnSuggestions.Invoke(answer.suggestions ?? new string[0]);
            if (answer.audio != null && !string.IsNullOrEmpty(answer.audio.base64))
                yield return Play(answer.audio.base64);
        }
    }

    UnityWebRequest Post(string path, object body)
    {
        var req = new UnityWebRequest(relayUrl.TrimEnd('/') + path, "POST");
        req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(JsonUtility.ToJson(body)));
        req.downloadHandler = new DownloadHandlerBuffer();
        req.SetRequestHeader("Content-Type", "application/json");
        if (!string.IsNullOrEmpty(playerToken))
            req.SetRequestHeader("Authorization", "Bearer " + playerToken);
        return req;
    }

    const int MaxListenSeconds = 30;
    const int ListenRate = 16000;

    public bool Listening { get; private set; }

#if UNITY_WEBGL
    public void StartListening() { OnFailed.Invoke("No microphone in WebGL builds"); }
    public void StopListening() { }
    void StopMicrophone() { }
#else
    AudioClip recording;
    string device;

    /// <summary>Start recording the player, for up to 30 seconds.</summary>
    public void StartListening()
    {
        if (Thinking || Listening) return;
        device = string.IsNullOrEmpty(microphoneName) ? null : microphoneName;
        recording = Microphone.devices.Length > 0 ? Microphone.Start(device, false, MaxListenSeconds, ListenRate) : null;
        if (recording == null)
        {
            OnFailed.Invoke("No microphone");
            return;
        }
        voice.Stop();
        Listening = true;
    }

    /// <summary>Stop recording, and say what was heard to the character.</summary>
    public void StopListening()
    {
        if (!Listening) return;
        // A recording that reached the limit has stopped by itself, back at 0.
        var length = Microphone.IsRecording(device) ? Microphone.GetPosition(device) : recording.samples;
        var clip = recording;
        recording = null;
        StopMicrophone();
        // Shorter than a word: a key pressed by accident.
        if (length >= clip.frequency / 4)
        {
            var heard = new float[length * clip.channels];
            clip.GetData(heard, 0);
            StartCoroutine(Hear(ToWav(heard, clip.channels, clip.frequency)));
        }
        Destroy(clip);
    }

    void StopMicrophone()
    {
        if (Listening) Microphone.End(device);
        Listening = false;
        if (recording != null) Destroy(recording);
        recording = null;
    }
#endif

    IEnumerator Hear(byte[] wav)
    {
        Thinking = true;
        using (var req = Post("/hear", new Recording { audio = Convert.ToBase64String(wav), mimeType = "audio/wav" }))
        {
            yield return req.SendWebRequest();
            Thinking = false;
            if (req.result != UnityWebRequest.Result.Success)
            {
                Debug.LogWarning("LoarNpc: " + req.error + " " + req.downloadHandler.text);
                OnFailed.Invoke(req.error);
                yield break;
            }
            var text = JsonUtility.FromJson<Heard>(req.downloadHandler.text).text;
            if (string.IsNullOrWhiteSpace(text)) yield break;
            OnHeard.Invoke(text);
            Say(text);
        }
    }

    /// <summary>16-bit mono, at most 16 kHz: all that speech needs, and small enough to send.</summary>
    static byte[] ToWav(float[] samples, int channels, int rate)
    {
        var frames = samples.Length / channels;
        var outRate = Math.Min(rate, ListenRate);
        var count = (int)((long)frames * outRate / rate);
        using (var stream = new MemoryStream(44 + count * 2))
        using (var writer = new BinaryWriter(stream))
        {
            writer.Write(Encoding.ASCII.GetBytes("RIFF"));
            writer.Write(36 + count * 2);
            writer.Write(Encoding.ASCII.GetBytes("WAVEfmt "));
            writer.Write(16);
            writer.Write((short)1);
            writer.Write((short)1);
            writer.Write(outRate);
            writer.Write(outRate * 2);
            writer.Write((short)2);
            writer.Write((short)16);
            writer.Write(Encoding.ASCII.GetBytes("data"));
            writer.Write(count * 2);
            for (var i = 0; i < count; i++)
            {
                // The average of every sample this one stands for.
                var from = (int)((long)i * rate / outRate) * channels;
                var to = (int)((long)(i + 1) * rate / outRate) * channels;
                var sum = 0f;
                for (var s = from; s < to; s++) sum += samples[s];
                var level = Math.Max(-1f, Math.Min(1f, sum / (to - from)));
                writer.Write((short)(level * short.MaxValue));
            }
            return stream.ToArray();
        }
    }

    IEnumerator Play(string base64)
    {
        // Usually an MP3, but some voices only come as WAV.
        var bytes = Convert.FromBase64String(base64);
        var isWav = bytes.Length > 4 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F';
        // Unity only decodes these from a URL, so it goes through a temporary file.
        var path = Path.Combine(Application.temporaryCachePath, "loar-npc-" + Guid.NewGuid().ToString("N") + (isWav ? ".wav" : ".mp3"));
        File.WriteAllBytes(path, bytes);
        try
        {
            using (var req = UnityWebRequestMultimedia.GetAudioClip(new Uri(path).AbsoluteUri, isWav ? AudioType.WAV : AudioType.MPEG))
            {
                yield return req.SendWebRequest();
                if (req.result != UnityWebRequest.Result.Success)
                {
                    Debug.LogWarning("LoarNpc: " + req.error);
                    yield break;
                }
                if (voice.clip != null) Destroy(voice.clip);
                voice.clip = DownloadHandlerAudioClip.GetContent(req);
                voice.Play();
            }
        }
        finally
        {
            File.Delete(path);
        }
    }

    // After the Animator, so it doesn't undo the mouth.
    void LateUpdate()
    {
        var level = 0f;
        if (voice.isPlaying)
        {
            voice.GetOutputData(samples, 0);
            var sum = 0f;
            foreach (var s in samples) sum += s * s;
            level = Mathf.Clamp01(Mathf.Sqrt(sum / samples.Length) * mouthSensitivity);
        }
        var before = open;
        open = Mathf.Lerp(open, level, 1f - Mathf.Exp(-20f * Time.deltaTime));
        if (blendShape >= 0) face.SetBlendShapeWeight(blendShape, open * 100f);
        else if (jawBone != null && (open > 0.001f || before > 0.001f)) MoveJaw();
    }

    Quaternion jawLeft;
    Quaternion jawTurn = Quaternion.identity;

    void MoveJaw()
    {
        // If no animation moved the jaw since last frame, take our own turn back first.
        if (jawBone.localRotation == jawLeft) jawBone.localRotation *= Quaternion.Inverse(jawTurn);
        jawTurn = Quaternion.Euler(jawOpenAngles * open);
        jawBone.localRotation *= jawTurn;
        jawLeft = jawBone.localRotation;
    }
}
