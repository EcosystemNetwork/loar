// LOAR NPC for Unreal Engine 5. Add this component to your character.
//
// It talks to your relay (loar-npc-relay.mjs), never to LOAR directly: a LOAR
// API key must not be inside a packaged game. Call Greet when the player walks
// up and Say from your dialogue UI, and bind OnLine (subtitles) and OnMood
// (animation), in Blueprint or C++.
#pragma once

#include "CoreMinimal.h"
#include "Components/ActorComponent.h"
#include "Interfaces/IHttpRequest.h"
#include "LoarNpcComponent.generated.h"

class FJsonObject;
class UAudioComponent;
class USoundAttenuation;
class USoundWaveProcedural;
namespace LoarNpcSound { struct FSound; }

/** Something you offered in the relay's `actions`, which the character chose to do. */
USTRUCT(BlueprintType)
struct LOARNPC_API FLoarNpcAction
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Name;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	TMap<FString, FString> Args;
};

USTRUCT(BlueprintType)
struct LOARNPC_API FLoarNpcObjective
{
	GENERATED_BODY()

	/** talk, go, find, deliver, defeat or other. */
	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Type;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Description;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	int32 Count = 1;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	int32 Done = 0;
};

USTRUCT(BlueprintType)
struct LOARNPC_API FLoarNpcQuest
{
	GENERATED_BODY()

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Id;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Title;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Summary;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	FString Reward;

	UPROPERTY(BlueprintReadOnly, Category = "LOAR")
	TArray<FLoarNpcObjective> Objectives;
};

DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FLoarNpcTextEvent, const FString&, Text);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FLoarNpcActionEvent, const FLoarNpcAction&, Action);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FLoarNpcQuestEvent, const FLoarNpcQuest&, Quest);
DECLARE_DYNAMIC_MULTICAST_DELEGATE_OneParam(FLoarNpcListEvent, const TArray<FString>&, Suggestions);

UCLASS(ClassGroup = (LOAR), meta = (BlueprintSpawnableComponent))
class LOARNPC_API ULoarNpcComponent : public UActorComponent
{
	GENERATED_BODY()

public:
	ULoarNpcComponent();

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR")
	FString RelayUrl = TEXT("http://localhost:8787");

	/** The character's entity ID on LOAR. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR")
	FString CharacterId;

	/** Optional: your player's login token, checked by the relay's context(). */
	UPROPERTY(BlueprintReadWrite, Category = "LOAR")
	FString PlayerToken;

	/** Optional: language the character speaks, such as French or pt-BR. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR")
	FString Language;

	/** Optional: how the voice fades with distance. Without it, it is heard everywhere. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR|Voice")
	TObjectPtr<USoundAttenuation> Attenuation;

	/** Morph target that opens the mouth, on any skeletal mesh of this actor. */
	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR|Voice")
	FName MouthMorphTarget = TEXT("jawOpen");

	UPROPERTY(EditAnywhere, BlueprintReadWrite, Category = "LOAR|Voice", meta = (ClampMin = "0", ClampMax = "20"))
	float MouthSensitivity = 5.f;

	/** The character said this. Show it as a subtitle. */
	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcTextEvent OnLine;

	/** neutral, happy, sad, angry, afraid or surprised. */
	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcTextEvent OnMood;

	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcActionEvent OnAction;

	/** The player has just taken this quest. Your server reports progress, not the game. */
	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcQuestEvent OnQuest;

	/** What the player could say next, when the relay asks for suggestions. */
	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcListEvent OnSuggestions;

	/** What was heard in a recording, just before the character is told. */
	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcTextEvent OnHeard;

	UPROPERTY(BlueprintAssignable, Category = "LOAR")
	FLoarNpcTextEvent OnFailed;

	/** Say something to the character. Ignored while they are still thinking. */
	UFUNCTION(BlueprintCallable, Category = "LOAR")
	void Say(const FString& Message);

	/** Have the character speak first, when the player walks up. */
	UFUNCTION(BlueprintCallable, Category = "LOAR")
	void Greet();

	/**
	 * Say what a recording of the player says. A whole WAV file of up to 30
	 * seconds, 16-bit mono at 16 kHz. Record it with Unreal's Audio Capture plugin.
	 */
	UFUNCTION(BlueprintCallable, Category = "LOAR")
	void SayRecording(const TArray<uint8>& WavFile);

	/** Forget the conversation. */
	UFUNCTION(BlueprintCallable, Category = "LOAR")
	void Forget();

	UFUNCTION(BlueprintPure, Category = "LOAR")
	bool IsThinking() const { return Request.IsValid(); }

	/** How open the mouth is, 0 to 1. For an Animation Blueprint that moves a jaw bone. */
	UFUNCTION(BlueprintPure, Category = "LOAR")
	float GetMouthOpen() const { return MouthOpen; }

	virtual void TickComponent(float DeltaTime, ELevelTick TickType, FActorComponentTickFunction* ThisTickFunction) override;
	virtual void EndPlay(const EEndPlayReason::Type EndPlayReason) override;

private:
	struct FSpoken
	{
		bool bPlayer = false;
		FString Text;
	};

	void Talk(const FString& Message);
	void Post(const FString& Path, const TSharedRef<FJsonObject>& Body, TFunction<void(const FJsonObject&)> Then);
	void Answered(const FString& Message, const FJsonObject& Answer);
	void Play(const FString& Base64);
	void StopVoice();
	void CancelRequest();
	void MoveMouth(float Open);

	UPROPERTY(Transient)
	TObjectPtr<UAudioComponent> Voice;

	UPROPERTY(Transient)
	TObjectPtr<USoundWaveProcedural> Wave;

	TArray<FSpoken> History;
	FHttpRequestPtr Request;
	TSharedPtr<LoarNpcSound::FSound> Sound;
	float SoundTime = 0.f;
	float MouthOpen = 0.f;
};
