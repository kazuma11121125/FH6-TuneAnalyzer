#pragma once

#include <nlohmann/json.hpp>

#include <bit>
#include <cmath>
#include <cstdint>
#include <span>
#include <stdexcept>

using J = nlohmann::json;
inline constexpr size_t packetSize = 324;

template<class T>
T wireValue(std::span<const unsigned char> packet, size_t offset) {
    uint32_t bits = 0;
    for (size_t index = 0; index < sizeof(T); ++index)
        bits |= static_cast<uint32_t>(packet[offset + index]) << (8 * index);
    if constexpr (sizeof(T) == 4) return std::bit_cast<T>(bits);
    else if constexpr (sizeof(T) == 2) return std::bit_cast<T>(static_cast<uint16_t>(bits));
    else return std::bit_cast<T>(static_cast<uint8_t>(bits));
}

inline uint32_t wireTimestamp(std::span<const unsigned char> packet) {
    return wireValue<uint32_t>(packet, 4);
}

inline J decode(std::span<const unsigned char> packet) {
    if (packet.size() != packetSize) throw std::invalid_argument("wrong FH6 packet size");
    using U32 = uint32_t;
    using S32 = int32_t;
    using U16 = uint16_t;
    using U8 = uint8_t;
    using S8 = int8_t;
    using F32 = float;
    J result = J::object();
    const auto add = [&result]<class T>(const char* name, T value) {
        if constexpr (std::is_floating_point_v<T>) result[name] = std::isfinite(value) ? J(value) : J(nullptr);
        else result[name] = value;
    };
#define FIELD(offset, type, name) add(#name, wireValue<type>(packet, offset));
#include "protocol.def"
#undef FIELD
    return result;
}
