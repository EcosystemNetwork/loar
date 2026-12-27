// LOAR NPC for Unity 2021.3+. Put it on your character with an AudioSource.
//
// It talks to your relay (loar-npc-relay.mjs), never to LOAR directly: a LOAR
// API key must not be inside a game build. Call Say("...") from your dialogue
// UI, and connect OnLine (subtitles) and OnMood (animation) in the Inspector.
//
// Not for WebGL builds, which can't play an MP3 from a file: use loar-npc.js.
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
    [Serializable] public class ListEvent : UnityEvent<string[]> { }

    [Header("Your relay")]
    public string relayUrl = "http://localhost:8787";
    [Tooltip("The character's entity ID on LOAR")]
    public string characterId;
    [Tooltip("Optional: your player's login token, checked by the relay's context()")]
    public string playerToken;
    [Tooltip("Optional: language the character speaks, such as French or pt-BR")]
    public string language;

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
    public TextEvent OnFailed = new TextEvent();

    public bool Thinking { get; private set; }

    [Serializable] class Line { public string who; public string text; }
    [Serializable] class Ask { public string characterId; public string message; public bool greet; public string language; public List<Line> history; }
    [Serializable] class Sound { public string contentType; public string base64; }
    [Serializable] class Answer { public string reply; public string mood; public ChosenAction action; public string[] suggestions; public Sound audio; }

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
        Thinking = false;
        voice.Stop();
        history.Clear();
    }

    void OnDisable()
    {
        // Unity stops the coroutine, so the flag has to be cleared here.
        Thinking = false;
    }

    IEnumerator Talk(string message)
    {
        Thinking = true;
        voice.Stop();
        var ask = new Ask { characterId = characterId, message = message, greet = message == null, language = language, history = history };
        using (var req = new UnityWebRequest(relayUrl.TrimEnd('/') + "/talk", "POST"))
        {
            req.uploadHandler = new UploadHandlerRaw(Encoding.UTF8.GetBytes(JsonUtility.ToJson(ask)));
            req.downloadHandler = new DownloadHandlerBuffer();
            req.SetRequestHeader("Content-Type", "application/json");
            if (!string.IsNullOrEmpty(playerToken))
                req.SetRequestHeader("Authorization", "Bearer " + playerToken);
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
            OnSuggestions.Invoke(answer.suggestions ?? new string[0]);
            if (answer.audio != null && !string.IsNullOrEmpty(answer.audio.base64))
                yield return Play(answer.audio.base64);
        }
    }

    IEnumerator Play(string base64)
    {
        // Unity only decodes MP3 from a URL, so it goes through a temporary file.
        var path = Path.Combine(Application.temporaryCachePath, "loar-npc-" + Guid.NewGuid().ToString("N") + ".mp3");
        File.WriteAllBytes(path, Convert.FromBase64String(base64));
        try
        {
            using (var req = UnityWebRequestMultimedia.GetAudioClip(new Uri(path).AbsoluteUri, AudioType.MPEG))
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
