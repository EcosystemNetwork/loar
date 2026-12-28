#include "LoarNpcSound.h"

#include <algorithm>
#include <cmath>
#include <cstring>

#ifdef THIRD_PARTY_INCLUDES_START
THIRD_PARTY_INCLUDES_START
#endif
#define MINIMP3_IMPLEMENTATION
#include "ThirdParty/minimp3.h"
#ifdef THIRD_PARTY_INCLUDES_END
THIRD_PARTY_INCLUDES_END
#endif

namespace LoarNpcSound
{
	namespace
	{
		uint32_t Read32(const uint8_t* P)
		{
			return P[0] | (P[1] << 8) | (P[2] << 16) | (static_cast<uint32_t>(P[3]) << 24);
		}

		uint16_t Read16(const uint8_t* P)
		{
			return static_cast<uint16_t>(P[0] | (P[1] << 8));
		}

		void AddMono(std::vector<int16_t>& Out, const int16_t* Frame, int Channels)
		{
			int Sum = 0;
			for (int C = 0; C < Channels; C++) Sum += Frame[C];
			Out.push_back(static_cast<int16_t>(Sum / Channels));
		}

		bool DecodeWav(const uint8_t* Data, size_t Size, FSound& Out)
		{
			int Channels = 0;
			size_t At = 12;
			while (Size - At >= 8)
			{
				const uint8_t* Chunk = Data + At;
				At += 8;
				// A streamed WAV may claim more than there is.
				const size_t Length = std::min<size_t>(Read32(Chunk + 4), Size - At);
				const uint8_t* Body = Data + At;
				if (std::memcmp(Chunk, "fmt ", 4) == 0 && Length >= 16)
				{
					const uint16_t Format = Read16(Body);
					// 0xFFFE is the extended header, which 16-bit PCM may use too.
					if ((Format != 1 && Format != 0xFFFE) || Read16(Body + 14) != 16) return false;
					Channels = Read16(Body + 2);
					Out.Rate = static_cast<int>(Read32(Body + 4));
				}
				else if (std::memcmp(Chunk, "data", 4) == 0)
				{
					if (Channels < 1 || Channels > 8 || Out.Rate < 8000 || Out.Rate > 192000) return false;
					const size_t FrameBytes = static_cast<size_t>(Channels) * 2;
					Out.Samples.reserve(Length / FrameBytes);
					int16_t Frame[8];
					for (size_t F = 0; F + FrameBytes <= Length; F += FrameBytes)
					{
						for (int C = 0; C < Channels; C++) Frame[C] = static_cast<int16_t>(Read16(Body + F + C * 2));
						AddMono(Out.Samples, Frame, Channels);
					}
					return !Out.Samples.empty();
				}
				// Chunks start at even positions.
				At = std::min(Size, At + Length + (Length & 1));
			}
			return false;
		}

		bool DecodeMp3(const uint8_t* Data, size_t Size, FSound& Out)
		{
			mp3dec_t Decoder;
			mp3dec_init(&Decoder);
			int16_t Pcm[MINIMP3_MAX_SAMPLES_PER_FRAME];
			while (Size > 0)
			{
				mp3dec_frame_info_t Info;
				const int Bytes = static_cast<int>(std::min<size_t>(Size, 1 << 30));
				const int Frames = mp3dec_decode_frame(&Decoder, Data, Bytes, Pcm, &Info);
				if (Info.frame_bytes <= 0) break;
				Data += Info.frame_bytes;
				Size -= static_cast<size_t>(Info.frame_bytes);
				if (Frames == 0) continue;
				if (Out.Rate == 0) Out.Rate = Info.hz;
				// Noise that looked like a frame of something else.
				if (Info.hz != Out.Rate) continue;
				for (int F = 0; F < Frames; F++) AddMono(Out.Samples, Pcm + F * Info.channels, Info.channels);
			}
			return !Out.Samples.empty();
		}
	}

	bool Decode(const uint8_t* Data, size_t Size, FSound& Out)
	{
		Out = FSound();
		const bool bWav = Size >= 12 && std::memcmp(Data, "RIFF", 4) == 0 && std::memcmp(Data + 8, "WAVE", 4) == 0;
		return bWav ? DecodeWav(Data, Size, Out) : DecodeMp3(Data, Size, Out);
	}

	float FSound::LoudnessAt(float Second) const
	{
		const long long Middle = static_cast<long long>(Second * Rate);
		const long long Half = Rate / 50;
		const long long From = std::max(0LL, Middle - Half);
		const long long To = std::min(static_cast<long long>(Samples.size()), Middle + Half);
		if (From >= To) return 0.f;
		double Sum = 0;
		for (long long I = From; I < To; I++)
		{
			const double S = Samples[static_cast<size_t>(I)] / 32768.0;
			Sum += S * S;
		}
		return static_cast<float>(std::sqrt(Sum / static_cast<double>(To - From)));
	}
}
