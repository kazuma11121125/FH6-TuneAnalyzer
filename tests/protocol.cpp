#include "../backend/protocol.hpp"

#include <array>
#include <iostream>

void require(bool condition, const char* label) {
    if (!condition) throw std::runtime_error(label);
}

int main() {
    std::array<unsigned char, packetSize> packet{};
    const auto write = [&packet](size_t offset, size_t width, uint32_t value) {
        for (size_t i = 0; i < width; ++i) packet[offset + i] = static_cast<unsigned char>(value >> (8 * i));
    };
    using U32 = uint32_t;
    using S32 = int32_t;
    using U16 = uint16_t;
    using U8 = uint8_t;
    using S8 = int8_t;
    using F32 = float;
    const auto value = []<class T>(size_t offset) -> T {
        if constexpr (std::is_floating_point_v<T>) return -0.25f - offset;
        if constexpr (std::is_unsigned_v<T>) return std::numeric_limits<T>::max() - offset % 17;
        return static_cast<T>(-1 - offset % 29);
    };
    const auto seed = [&]<class T>(size_t offset) {
        using Bits = std::conditional_t<sizeof(T) == 4, uint32_t,
                     std::conditional_t<sizeof(T) == 2, uint16_t, uint8_t>>;
        write(offset, sizeof(T), std::bit_cast<Bits>(value.operator()<T>(offset)));
    };
#define FIELD(offset, type, name) seed.operator()<type>(offset);
#include "../backend/protocol.def"
#undef FIELD
    packet[323] = 0xa5;
    const auto parsed = decode(packet);
    require(parsed.size() == 88, "field count");
#define FIELD(offset, type, name) require(parsed.at(#name) == J(value.operator()<type>(offset)), #name);
#include "../backend/protocol.def"
#undef FIELD
    require(wireTimestamp(packet) == parsed["TimestampMS"], "timestamp");
    for (size_t length = 0; length < packet.size(); ++length) {
        bool rejected = false;
        try { decode({packet.data(), length}); }
        catch (const std::invalid_argument&) { rejected = true; }
        require(rejected, "short packet");
    }
    std::array<unsigned char, 325> oversized{};
    bool rejected = false;
    try { decode(oversized); }
    catch (const std::invalid_argument&) { rejected = true; }
    require(rejected, "oversized packet");
    write(256, 4, 0x7fc00000);
    require(decode(packet)["Speed"].is_null(), "non-finite value");
    std::cout << "FH6 protocol checks passed\n";
}
