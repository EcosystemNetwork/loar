// Turns the MP3 or WAV a character's voice comes as into samples. Unreal can't
// decode either while a game runs. Plain C++, so it can be tested without the engine.
#pragma once

#include <cstddef>
#include <cstdint>
#include <vector>

namespace LoarNpcSound
{
	struct FSound
	{
		/** Mono, so it can be placed in the world. */
		std::vector<int16_t> Samples;
		int Rate = 0;

		float Seconds() const { return Rate > 0 ? static_cast<float>(Samples.size()) / Rate : 0.f; }

		/** Loudness around a moment, 0 to 1. */
		float LoudnessAt(float Second) const;
	};

	/** False if this is neither an MP3 nor a 16-bit WAV. */
	bool Decode(const uint8_t* Data, size_t Size, FSound& Out);
}
