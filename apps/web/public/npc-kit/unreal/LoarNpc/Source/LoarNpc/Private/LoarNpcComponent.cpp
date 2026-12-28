#include "LoarNpcComponent.h"

#include "Components/AudioComponent.h"
#include "Components/SkeletalMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "GameFramework/Actor.h"
#include "HttpModule.h"
#include "Interfaces/IHttpResponse.h"
#include "LoarNpcSound.h"
#include "Misc/Base64.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"
#include "Sound/SoundAttenuation.h"
#include "Sound/SoundWaveProcedural.h"

DEFINE_LOG_CATEGORY_STATIC(LogLoarNpc, Log, All);

namespace
{
	constexpr int32 MaxHistory = 20;

	FString TextOf(const FJsonObject& From, const TCHAR* Field)
	{
		FString Value;
		From.TryGetStringField(Field, Value);
		return Value;
	}

	TSharedPtr<FJsonObject> Parse(const FString& Text)
	{
		TSharedPtr<FJsonObject> Object;
		FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Object);
		return Object;
	}

	/** Each object in a list. */
	void ForEach(const FJsonObject& From, const TCHAR* Field, TFunctionRef<void(const FJsonObject&)> Do)
	{
		const TArray<TSharedPtr<FJsonValue>>* Values = nullptr;
		if (!From.TryGetArrayField(Field, Values)) return;
		for (const TSharedPtr<FJsonValue>& Value : *Values)
		{
			const TSharedPtr<FJsonObject>* Object = nullptr;
			if (Value.IsValid() && Value->TryGetObject(Object)) Do(**Object);
		}
	}
}

ULoarNpcComponent::ULoarNpcComponent()
{
	PrimaryComponentTick.bCanEverTick = true;
}

void ULoarNpcComponent::Say(const FString& Message)
{
	const FString Trimmed = Message.TrimStartAndEnd();
	if (!Trimmed.IsEmpty()) Talk(Trimmed);
}

void ULoarNpcComponent::Greet()
{
	Talk(FString());
}

void ULoarNpcComponent::Talk(const FString& Message)
{
	if (IsThinking()) return;
	StopVoice();

	TArray<TSharedPtr<FJsonValue>> Lines;
	for (const FSpoken& Line : History)
	{
		const TSharedRef<FJsonObject> Object = MakeShared<FJsonObject>();
		Object->SetStringField(TEXT("who"), Line.bPlayer ? TEXT("visitor") : TEXT("character"));
		Object->SetStringField(TEXT("text"), Line.Text);
		Lines.Add(MakeShared<FJsonValueObject>(Object));
	}
	const TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
	Body->SetStringField(TEXT("characterId"), CharacterId);
	Body->SetStringField(TEXT("message"), Message);
	Body->SetBoolField(TEXT("greet"), Message.IsEmpty());
	Body->SetStringField(TEXT("language"), Language);
	Body->SetArrayField(TEXT("history"), Lines);
	Post(TEXT("/talk"), Body, [this, Message](const FJsonObject& Answer) { Answered(Message, Answer); });
}

void ULoarNpcComponent::SayRecording(const TArray<uint8>& WavFile)
{
	if (IsThinking() || WavFile.Num() == 0) return;
	StopVoice();
	const TSharedRef<FJsonObject> Body = MakeShared<FJsonObject>();
	Body->SetStringField(TEXT("audio"), FBase64::Encode(WavFile));
	Body->SetStringField(TEXT("mimeType"), TEXT("audio/wav"));
	Post(TEXT("/hear"), Body, [this](const FJsonObject& Answer)
	{
		const FString Heard = TextOf(Answer, TEXT("text")).TrimStartAndEnd();
		if (Heard.IsEmpty()) return;
		OnHeard.Broadcast(Heard);
		Say(Heard);
	});
}

void ULoarNpcComponent::Post(const FString& Path, const TSharedRef<FJsonObject>& Body, TFunction<void(const FJsonObject&)> Then)
{
	FString Url = RelayUrl;
	Url.RemoveFromEnd(TEXT("/"));
	FString Content;
	FJsonSerializer::Serialize(Body, TJsonWriterFactory<>::Create(&Content));

	Request = FHttpModule::Get().CreateRequest();
	Request->SetURL(Url + Path);
	Request->SetVerb(TEXT("POST"));
	Request->SetHeader(TEXT("Content-Type"), TEXT("application/json"));
	if (!PlayerToken.IsEmpty()) Request->SetHeader(TEXT("Authorization"), TEXT("Bearer ") + PlayerToken);
	Request->SetContentAsString(Content);
	Request->SetTimeout(300.f);
	// Not called once this component is gone, or after CancelRequest().
	Request->OnProcessRequestComplete().BindWeakLambda(this,
		[this, Then = MoveTemp(Then)](FHttpRequestPtr, FHttpResponsePtr Response, bool bConnected)
		{
			// Keeps this function alive while a new request takes its place.
			const FHttpRequestPtr Finished = MoveTemp(Request);
			Request.Reset();
			const TSharedPtr<FJsonObject> Answer =
				bConnected && Response.IsValid() ? Parse(Response->GetContentAsString()) : nullptr;
			if (Answer.IsValid() && Response->GetResponseCode() == 200)
			{
				Then(*Answer);
				return;
			}
			const FString Reason = Answer.IsValid() ? TextOf(*Answer, TEXT("error")) : FString();
			UE_LOG(LogLoarNpc, Warning, TEXT("%s: %s"), *Finished->GetURL(), Reason.IsEmpty() ? TEXT("no answer") : *Reason);
			OnFailed.Broadcast(Reason.IsEmpty() ? FString(TEXT("No answer")) : Reason);
		});
	Request->ProcessRequest();
}

void ULoarNpcComponent::Answered(const FString& Message, const FJsonObject& Answer)
{
	const FString Reply = TextOf(Answer, TEXT("reply"));
	if (!Message.IsEmpty()) History.Add({true, Message});
	History.Add({false, Reply});
	if (History.Num() > MaxHistory) History.RemoveAt(0, History.Num() - MaxHistory);

	// Before the events, so a handler that calls Say or Forget also stops it.
	const TSharedPtr<FJsonObject>* Audio = nullptr;
	if (Answer.TryGetObjectField(TEXT("audio"), Audio)) Play(TextOf(**Audio, TEXT("base64")));

	OnMood.Broadcast(TextOf(Answer, TEXT("mood")));
	OnLine.Broadcast(Reply);

	const TSharedPtr<FJsonObject>* Chosen = nullptr;
	if (Answer.TryGetObjectField(TEXT("action"), Chosen))
	{
		FLoarNpcAction Action;
		Action.Name = TextOf(**Chosen, TEXT("name"));
		ForEach(**Chosen, TEXT("args"), [&Action](const FJsonObject& Arg)
		{
			Action.Args.Add(TextOf(Arg, TEXT("name")), TextOf(Arg, TEXT("value")));
		});
		OnAction.Broadcast(Action);
	}

	const TSharedPtr<FJsonObject>* Taken = nullptr;
	if (Answer.TryGetObjectField(TEXT("quest"), Taken))
	{
		FLoarNpcQuest Quest;
		Quest.Id = TextOf(**Taken, TEXT("id"));
		Quest.Title = TextOf(**Taken, TEXT("title"));
		Quest.Summary = TextOf(**Taken, TEXT("summary"));
		Quest.Reward = TextOf(**Taken, TEXT("reward"));
		ForEach(**Taken, TEXT("objectives"), [&Quest](const FJsonObject& From)
		{
			FLoarNpcObjective& Objective = Quest.Objectives.AddDefaulted_GetRef();
			Objective.Type = TextOf(From, TEXT("type"));
			Objective.Description = TextOf(From, TEXT("description"));
			From.TryGetNumberField(TEXT("count"), Objective.Count);
			From.TryGetNumberField(TEXT("done"), Objective.Done);
		});
		OnQuest.Broadcast(Quest);
	}

	TArray<FString> Suggestions;
	Answer.TryGetStringArrayField(TEXT("suggestions"), Suggestions);
	OnSuggestions.Broadcast(Suggestions);
}

void ULoarNpcComponent::Play(const FString& Base64)
{
	TArray<uint8> Bytes;
	const TSharedPtr<LoarNpcSound::FSound> Decoded = MakeShared<LoarNpcSound::FSound>();
	if (!FBase64::Decode(Base64, Bytes) || !LoarNpcSound::Decode(Bytes.GetData(), Bytes.Num(), *Decoded))
	{
		UE_LOG(LogLoarNpc, Warning, TEXT("The voice could not be played"));
		return;
	}
	AActor* Owner = GetOwner();
	if (!Owner) return;
	if (!Voice)
	{
		Voice = NewObject<UAudioComponent>(Owner);
		Voice->bAutoActivate = false;
		Voice->SetupAttachment(Owner->GetRootComponent());
		Voice->RegisterComponent();
	}
	Voice->AttenuationSettings = Attenuation;
	Voice->bAllowSpatialization = Attenuation != nullptr;

	Wave = NewObject<USoundWaveProcedural>(this);
	Wave->SetSampleRate(Decoded->Rate);
	Wave->NumChannels = 1;
	// It would play silence for ever after the last sample. TickComponent stops it.
	Wave->Duration = 10000.f;
	Wave->SoundGroup = SOUNDGROUP_Voice;
	Wave->bLooping = false;
	Wave->QueueAudio(reinterpret_cast<const uint8*>(Decoded->Samples.data()), static_cast<int32>(Decoded->Samples.size() * sizeof(int16)));
	Voice->SetSound(Wave);
	Voice->Play();
	Sound = Decoded;
	SoundTime = 0.f;
}

void ULoarNpcComponent::TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction)
{
	Super::TickComponent(DeltaTime, TickType, ThisTickFunction);
	float Level = 0.f;
	if (Sound.IsValid())
	{
		SoundTime += DeltaTime;
		Level = FMath::Clamp(Sound->LoudnessAt(SoundTime) * MouthSensitivity, 0.f, 1.f);
		// A little longer than the sound, for what the mixer still holds.
		if (SoundTime > Sound->Seconds() + 0.3f) StopVoice();
	}
	const float Open = FMath::Lerp(MouthOpen, Level, 1.f - FMath::Exp(-20.f * DeltaTime));
	MoveMouth(Open < 0.001f ? 0.f : Open);
}

void ULoarNpcComponent::MoveMouth(float Open)
{
	// Left alone while closed, so your own facial animation can use it.
	if (Open == MouthOpen) return;
	MouthOpen = Open;
	const AActor* Owner = GetOwner();
	if (!Owner || MouthMorphTarget.IsNone()) return;
	TArray<USkeletalMeshComponent*> Meshes;
	Owner->GetComponents(Meshes);
	for (USkeletalMeshComponent* Mesh : Meshes) Mesh->SetMorphTarget(MouthMorphTarget, MouthOpen);
}

void ULoarNpcComponent::StopVoice()
{
	Sound.Reset();
	if (Voice) Voice->Stop();
	Wave = nullptr;
}

void ULoarNpcComponent::CancelRequest()
{
	if (!Request.IsValid()) return;
	const FHttpRequestPtr Cancelled = MoveTemp(Request);
	Request.Reset();
	Cancelled->OnProcessRequestComplete().Unbind();
	Cancelled->CancelRequest();
}

void ULoarNpcComponent::Forget()
{
	CancelRequest();
	StopVoice();
	History.Reset();
}

void ULoarNpcComponent::EndPlay(const EEndPlayReason::Type EndPlayReason)
{
	CancelRequest();
	StopVoice();
	Super::EndPlay(EndPlayReason);
}
