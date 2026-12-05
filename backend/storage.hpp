#pragma once

#include "protocol.hpp"

#include <filesystem>
#include <sqlite3.h>
#include <limits>
#include <memory>
#include <string_view>

namespace fs = std::filesystem;

class Database {
public:
    explicit Database(const fs::path& path) {
        sqlite3* connection = nullptr;
        const auto rc = sqlite3_open(path.string().c_str(), &connection);
        db.reset(connection);
        check(rc);
        check(sqlite3_busy_timeout(db.get(), 5000));
        exec("PRAGMA foreign_keys=ON");
    }

    void exec(const char* sql) {
        check(sqlite3_exec(db.get(), sql, nullptr, nullptr, nullptr));
    }

    void check(int rc) const {
        if (rc != SQLITE_OK) throw std::runtime_error(sqlite3_errmsg(db.get()));
    }

    sqlite3* get() const { return db.get(); }

private:
    std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db{nullptr, sqlite3_close};
};

class Statement {
public:
    Statement(Database& database, const char* sql) : db(database) {
        sqlite3_stmt* statement = nullptr;
        const auto rc = sqlite3_prepare_v2(db.get(), sql, -1, &statement, nullptr);
        stmt.reset(statement);
        db.check(rc);
    }

    void bind(int index, int64_t value) {
        db.check(sqlite3_bind_int64(stmt.get(), index, value));
    }

    void bind(int index, const std::string& value) {
        db.check(sqlite3_bind_text(stmt.get(), index, value.data(), static_cast<int>(value.size()), SQLITE_TRANSIENT));
    }

    void bind(int index, std::span<const unsigned char> value) {
        db.check(sqlite3_bind_blob(stmt.get(), index, value.data(), static_cast<int>(value.size()), SQLITE_TRANSIENT));
    }

    bool step() {
        const auto rc = sqlite3_step(stmt.get());
        if (rc == SQLITE_ROW) return true;
        if (rc != SQLITE_DONE) db.check(rc);
        return false;
    }

    sqlite3_stmt* get() const { return stmt.get(); }

    void reset() { db.check(sqlite3_reset(stmt.get())); }

    int64_t integer(int column) const { return sqlite3_column_int64(stmt.get(), column); }

    std::string string(int column) const {
        const auto* data = sqlite3_column_text(stmt.get(), column);
        return data ? std::string(reinterpret_cast<const char*>(data), sqlite3_column_bytes(stmt.get(), column)) : "";
    }

    bool isNull(int column) const { return sqlite3_column_type(stmt.get(), column) == SQLITE_NULL; }

    std::span<const unsigned char> blob(int column) const {
        return {static_cast<const unsigned char*>(sqlite3_column_blob(stmt.get(), column)),
                static_cast<size_t>(sqlite3_column_bytes(stmt.get(), column))};
    }

private:
    Database& db;
    std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> stmt{nullptr, sqlite3_finalize};
};

inline void initialize(Database& db) {
    db.exec(R"SQL(
        PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS sessions(
            id INTEGER PRIMARY KEY, started_ms INTEGER NOT NULL, ended_ms INTEGER,
            status TEXT NOT NULL, metadata TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS packets(
            session_id INTEGER NOT NULL REFERENCES sessions(id),
            sequence INTEGER NOT NULL, received_ms INTEGER NOT NULL,
            game_ms INTEGER, payload BLOB NOT NULL,
            PRIMARY KEY(session_id, sequence)
        ) WITHOUT ROWID;
        UPDATE sessions SET status='interrupted' WHERE status='recording';
    )SQL");
}
