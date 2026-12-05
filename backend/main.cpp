#include "storage.hpp"

#include <utility>
#include <boost/asio.hpp>
#include <boost/beast.hpp>
#include <boost/beast/websocket.hpp>
#include <boost/lockfree/spsc_queue.hpp>

#include <array>
#include <atomic>
#include <charconv>
#include <csignal>
#include <chrono>
#include <fstream>
#include <iostream>
#include <mutex>
#include <optional>
#include <thread>

namespace net = boost::asio;
namespace beast = boost::beast;
namespace http = beast::http;
namespace websocket = beast::websocket;
using net::ip::tcp;
using net::ip::udp;
using namespace std::chrono_literals;

int64_t wallTime() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

struct Datagram {
    int64_t sequence = 0;
    int64_t received = 0;
    size_t size = 0;
    std::array<unsigned char, 65536> bytes{};
};

class Capture {
public:
    Capture(const fs::path& database, unsigned short port)
        : writer(database), insert(writer, "INSERT INTO packets VALUES(?,?,?,?,?)"),
          socket(udpIo, {udp::v4(), port}) {
        socket.set_option(net::socket_base::receive_buffer_size(1024 * 1024));
        socket.non_blocking(true);
    }

    void receive(std::stop_token stop) {
        Datagram packet;
        udp::endpoint sender;
        while (!stop.stop_requested()) {
            boost::system::error_code error;
            packet.size = socket.receive_from(net::buffer(packet.bytes), sender, 0, error);
            if (error) {
                if (error == net::error::would_block || error == net::error::try_again) {
                    std::this_thread::sleep_for(1ms);
                } else {
                    ++socketErrors;
                    std::this_thread::sleep_for(10ms);
                }
                continue;
            }
            packet.received = wallTime();
            packet.sequence = received.load(std::memory_order_relaxed) + 1;
            if (!queue.push(packet)) ++dropped;
            received.store(packet.sequence, std::memory_order_release);
        }
    }

    void process(std::stop_token stop) {
        while (!stop.stop_requested()) {
            try {
                {
                    std::lock_guard lock(recordingMutex);
                    drain(128, received.load(std::memory_order_acquire));
                }
            } catch (const std::exception& error) {
                std::lock_guard lock(recordingMutex);
                storageError = error.what();
            }
            if (queue.empty()) std::this_thread::sleep_for(2ms);
            else std::this_thread::yield();
        }
    }

    int64_t start(const J& metadata) {
        std::lock_guard lock(recordingMutex);
        if (session != 0) throw std::runtime_error("already recording");
        Statement create(writer, "INSERT INTO sessions(started_ms,status,metadata) VALUES(?,'recording',?)");
        create.bind(1, wallTime());
        create.bind(2, metadata.dump());
        create.step();
        startAfter = received.load(std::memory_order_acquire);
        startDrops = dropped.load();
        storageError.clear();
        session = sqlite3_last_insert_rowid(writer.get());
        return session;
    }

    void stop() {
        std::lock_guard lock(recordingMutex);
        if (session == 0) return;
        const auto cutoff = received.load(std::memory_order_acquire);
        while (const auto* packet = (queue.empty() ? nullptr : &queue.front())) {
            if (packet->sequence > cutoff) break;
            drain(128, cutoff);
        }
        Statement finish(writer, "UPDATE sessions SET ended_ms=?, status=? WHERE id=?");
        finish.bind(1, wallTime());
        finish.bind(2, storageError.empty() ? (dropped.load() == startDrops ? "completed" : "queue_loss") : "storage_error");
        finish.bind(3, session);
        finish.step();
        session = 0;
    }

    std::string snapshot() {
        J current;
        {
            std::lock_guard lock(sampleMutex);
            current = sample;
        }
        std::lock_guard lock(recordingMutex);
        const auto age = current.is_null() ? -1 : wallTime() - current["ReceivedMS"].get<int64_t>();
        return J{{"sample", current}, {"recording", session}, {"storageError", storageError},
            {"health", {{"received", received.load()}, {"invalid", invalid.load()},
                         {"queueDrops", dropped.load()}, {"socketErrors", socketErrors.load()},
                         {"intervalGaps", gaps.load()}, {"clockResets", clockResets.load()},
                         {"receiveHz", frequency.load()}, {"stale", age < 0 || age >= 1000}}}}.dump();
    }

private:
    void drain(size_t limit, int64_t cutoff = INT64_MAX) {
        const auto* front = (queue.empty() ? nullptr : &queue.front());
        if (!front || front->sequence > cutoff) return;
        const bool recording = session != 0;
        if (recording) writer.exec("BEGIN");
        bool processingPacket = false;
        try {
            J newest;
            size_t count = 0;
            while (count < limit && (front = (queue.empty() ? nullptr : &queue.front())) && front->sequence <= cutoff) {
                processingPacket = true;
                const auto& packet = *front;
                const std::span<const unsigned char> bytes(packet.bytes.data(), packet.size);
                const bool valid = bytes.size() == packetSize;
                std::optional<uint32_t> timestamp;
                if (valid) {
                    timestamp = wireTimestamp(bytes);
                    observe(*timestamp, packet.received);
                    newest = decode(bytes);
                    newest["ReceivedMS"] = packet.received;
                    newest["Sequence"] = packet.sequence;
                } else {
                    ++invalid;
                }
                if (recording && packet.sequence > startAfter) {
                    insert.bind(1, session);
                    insert.bind(2, packet.sequence);
                    insert.bind(3, packet.received);
                    if (timestamp) insert.bind(4, *timestamp);
                    else writer.check(sqlite3_bind_null(insert.get(), 4));
                    insert.bind(5, bytes);
                    insert.step();
                    insert.reset();
                }
                queue.pop();
                processingPacket = false;
                ++count;
            }
            if (recording) writer.exec("COMMIT");
            if (!newest.is_null()) {
                std::lock_guard lock(sampleMutex);
                sample = std::move(newest);
            }
        } catch (...) {
            sqlite3_reset(insert.get());
            if (recording && !sqlite3_get_autocommit(writer.get())) writer.exec("ROLLBACK");
            // Release a failed entry so disk errors cannot stall reception indefinitely.
            if (processingPacket) queue.pop();
            throw;
        }
    }

    void observe(uint32_t tick, int64_t hostTime) {
        if (lastTick) {
            const uint32_t elapsed = tick - *lastTick;
            if (elapsed > 0x7fffffffu) {
                ++clockResets;
                averageInterval = 0;
            } else if (elapsed > 0) {
                if (averageInterval > 0 && elapsed > 3 * averageInterval && elapsed > 30) ++gaps;
                averageInterval = averageInterval == 0 ? elapsed : 0.95 * averageInterval + 0.05 * elapsed;
            }
        }
        lastTick = tick;
        if (!frequencyStart) frequencyStart = hostTime;
        ++frequencyCount;
        if (hostTime - frequencyStart >= 1000) {
            frequency = 1000.0 * frequencyCount / (hostTime - frequencyStart);
            frequencyStart = hostTime;
            frequencyCount = 0;
        }
    }

    Database writer;
    Statement insert;
    net::io_context udpIo;
    udp::socket socket;
    boost::lockfree::spsc_queue<Datagram> queue{1024};
    std::atomic<int64_t> received{0}, dropped{0}, invalid{0}, socketErrors{0}, gaps{0}, clockResets{0};
    std::atomic<double> frequency{0};
    std::mutex sampleMutex, recordingMutex;
    J sample;
    int64_t session = 0, startAfter = 0, startDrops = 0, frequencyStart = 0, frequencyCount = 0;
    std::string storageError;
    std::optional<uint32_t> lastTick;
    double averageInterval = 0;
};

int64_t positiveInteger(std::string_view text, bool allowZero = false) {
    int64_t value = 0;
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (error != std::errc{} || end != text.data() + text.size() || value < (allowZero ? 0 : 1))
        throw std::invalid_argument("invalid integer");
    return value;
}

class LiveStream : public std::enable_shared_from_this<LiveStream> {
public:
    LiveStream(beast::tcp_stream stream, Capture& state)
        : socket(std::move(stream)), timer(socket.get_executor()), capture(state) {}

    void open(http::request<http::string_body> request) {
        upgrade = std::move(request);
        beast::get_lowest_layer(socket).expires_never();
        socket.set_option(websocket::stream_base::timeout::suggested(beast::role_type::server));
        socket.read_message_max(1024);
        socket.async_accept(upgrade, [self = shared_from_this()](beast::error_code ec) {
            if (!ec) {
                self->socket.text(true);
                self->read();
                self->send();
            }
        });
    }

private:
    void read() {
        socket.async_read(buffer, [self = shared_from_this()](beast::error_code ec, size_t) {
            if (ec) {
                self->closed = true;
                self->timer.cancel();
                return;
            }
            self->buffer.consume(self->buffer.size());
            self->read();
        });
    }

    void send() {
        if (closed) return;
        message = capture.snapshot();
        socket.async_write(net::buffer(message), [self = shared_from_this()](beast::error_code ec, size_t) {
            if (ec || self->closed) return;
            self->timer.expires_after(100ms);
            self->timer.async_wait([self](beast::error_code waitError) {
                if (!waitError) self->send();
            });
        });
    }

    websocket::stream<beast::tcp_stream> socket;
    net::steady_timer timer;
    Capture& capture;
    http::request<http::string_body> upgrade;
    beast::flat_buffer buffer;
    std::string message;
    bool closed = false;
};

class HttpSession : public std::enable_shared_from_this<HttpSession> {
public:
    HttpSession(tcp::socket socket, Capture& state, net::thread_pool& workers, fs::path path)
        : stream(std::move(socket)), capture(state), pool(workers), database(std::move(path)) {}

    void read() {
        parser.body_limit(32768);
        stream.expires_after(10s);
        http::async_read(stream, buffer, parser, [self = shared_from_this()](beast::error_code ec, size_t) {
            if (!ec) self->dispatch(self->parser.release());
        });
    }

private:
    void dispatch(http::request<http::string_body> request) {
        if (request[http::field::origin].size() &&
            request[http::field::origin] != "http://" + std::string(request[http::field::host]) &&
            request[http::field::origin] != "https://" + std::string(request[http::field::host])) {
            response.result(http::status::forbidden);
            response.body() = R"({"error":"origin mismatch"})";
            write();
            return;
        }
        if (request.target() == "/ws/live" && websocket::is_upgrade(request)) {
            std::make_shared<LiveStream>(std::move(stream), capture)->open(std::move(request));
            return;
        }
        net::post(pool, [self = shared_from_this(), request = std::move(request)] {
            self->response.version(request.version());
            self->response.set(http::field::content_type, "application/json");
            try {
                self->route(request);
            } catch (const std::exception& error) {
                self->response.result(http::status::bad_request);
                self->response.body() = J{{"error", error.what()}}.dump();
            }
            net::post(self->stream.get_executor(), [self] { self->write(); });
        });
    }

    void route(const http::request<http::string_body>& request) {
        const std::string path(request.target());
        if (path == "/api/start" && request.method() == http::verb::post) {
            auto metadata = J::parse(request.body());
            if (!metadata.is_object()) throw std::invalid_argument("expected metadata object");
            response.body() = J{{"id", capture.start(metadata)}}.dump();
        } else if (path == "/api/stop" && request.method() == http::verb::post) {
            capture.stop();
            response.body() = "{}";
        } else if (request.method() != http::verb::get) {
            response.result(http::status::method_not_allowed);
            response.body() = R"({"error":"method not allowed"})";
        } else if (path == "/api/sessions") {
            Database db(database);
            Statement query(db, "SELECT id,started_ms,ended_ms,status,metadata FROM sessions ORDER BY id DESC");
            J items = J::array();
            while (query.step()) {
                items.push_back({{"id", query.integer(0)}, {"startedMS", query.integer(1)},
                    {"endedMS", query.isNull(2) ? J(nullptr) : J(query.integer(2))},
                    {"status", query.string(3)}, {"metadata", J::parse(query.string(4))}});
            }
            response.body() = items.dump();
        } else if (path.starts_with("/api/session/")) {
            const std::string_view target(path);
            const auto question = target.find('?');
            const auto id = positiveInteger(target.substr(13, question == target.npos ? question : question - 13));
            int64_t after = 0;
            if (question != target.npos) {
                const auto query = target.substr(question + 1);
                if (!query.starts_with("after=")) throw std::invalid_argument("expected after cursor");
                after = positiveInteger(query.substr(6), true);
            }
            Database db(database);
            Statement exists(db, "SELECT 1 FROM sessions WHERE id=?");
            exists.bind(1, id);
            if (!exists.step()) {
                notFound();
                return;
            }
            Statement rows(db, "SELECT sequence,received_ms,payload FROM packets WHERE session_id=? AND sequence>? AND game_ms IS NOT NULL ORDER BY sequence LIMIT 2048");
            rows.bind(1, id);
            rows.bind(2, after);
            J samples = J::array();
            while (rows.step()) {
                auto sample = decode(rows.blob(2));
                sample["Sequence"] = rows.integer(0);
                sample["ReceivedMS"] = rows.integer(1);
                after = rows.integer(0);
                samples.push_back(std::move(sample));
            }
            response.body() = J{{"samples", std::move(samples)}, {"after", after}}.dump();
        } else {
            fs::path file = "frontend/dist";
            if (path == "/") file /= "index.html";
            else if (path.starts_with("/assets/") && path.find("..") == path.npos && path.find('\\') == path.npos)
                file /= path.substr(1);
            else {
                notFound();
                return;
            }
            std::ifstream input(file, std::ios::binary);
            if (!input) {
                notFound();
                return;
            }
            response.set(http::field::content_type, file.extension() == ".js" ? "text/javascript"
                : file.extension() == ".css" ? "text/css" : "text/html; charset=utf-8");
            response.body().assign(std::istreambuf_iterator<char>(input), {});
        }
    }

    void notFound() {
        response.result(http::status::not_found);
        response.body() = R"({"error":"not found"})";
    }

    void write() {
        response.keep_alive(false);
        response.prepare_payload();
        stream.expires_after(10s);
        http::async_write(stream, response, [self = shared_from_this()](beast::error_code, size_t) {
            beast::error_code ignored;
            self->stream.socket().shutdown(tcp::socket::shutdown_send, ignored);
        });
    }

    beast::tcp_stream stream;
    beast::flat_buffer buffer;
    http::request_parser<http::string_body> parser;
    http::response<http::string_body> response{http::status::ok, 11};
    Capture& capture;
    net::thread_pool& pool;
    fs::path database;
};

int main(int argc, char** argv) {
    try {
        J config = J::object();
        if (argc > 1) {
            std::ifstream input(argv[1]);
            if (!input) throw std::runtime_error("cannot open configuration");
            input >> config;
        }
        const auto database = fs::path(config.value("database", std::string("data/telemetry.sqlite3")));
        if (database.has_parent_path()) fs::create_directories(database.parent_path());
        net::io_context io;
        const auto port = [&config](const char* name, int fallback) {
            const auto value = config.value(name, fallback);
            if (value < 1 || value > 65535) throw std::invalid_argument("invalid port");
            return static_cast<unsigned short>(value);
        };
        tcp::acceptor acceptor(io, {net::ip::make_address(config.value("httpAddress", std::string("127.0.0.1"))),
                                    port("httpPort", 8080)});
        Database db(database);
        initialize(db);
        Capture capture(database, port("udpPort", 20440));
        net::thread_pool workers(4);
        std::jthread receiver([&capture](std::stop_token stop) { capture.receive(stop); });
        std::jthread writer([&capture](std::stop_token stop) { capture.process(stop); });
        net::signal_set signals(io, SIGINT, SIGTERM);
        signals.async_wait([&io](beast::error_code ec, int) {
            if (!ec) io.stop();
        });
        std::function<void()> next;
        next = [&] {
            acceptor.async_accept([&](beast::error_code ec, tcp::socket socket) {
                if (!ec) std::make_shared<HttpSession>(std::move(socket), capture, workers, database)->read();
                if (acceptor.is_open()) next();
            });
        };
        next();
        std::cout << "HTTP " << acceptor.local_endpoint() << " / UDP " << port("udpPort", 20440) << std::endl;
        io.run();
        workers.join();
        receiver.request_stop();
        receiver.join();
        writer.request_stop();
        writer.join();
        capture.stop();
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        return 1;
    }
}
