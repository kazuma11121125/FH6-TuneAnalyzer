#include "protocol.hpp"
#include <boost/asio.hpp>
#include <boost/beast.hpp>
#include <filesystem>
#include <fstream>
#include <mutex>
#include <thread>
#include <chrono>
#include <iostream>
#include <sstream>
#include <array>
namespace fs=std::filesystem;namespace net=boost::asio;namespace http=boost::beast::http;using tcp=net::ip::tcp;using udp=net::ip::udp;
std::mutex mx;J latest=nullptr;std::string active;std::ofstream raw,logfile;uint64_t seq=0;
uint64_t now(){return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch()).count();}
std::string read(fs::path p){std::ifstream f(p,std::ios::binary);return {std::istreambuf_iterator<char>(f),{}};}
bool valid(std::string s){return !s.empty()&&s.find_first_not_of("0123456789")==std::string::npos;}
void receive(){net::io_context io;udp::socket sock(io,udp::endpoint(udp::v4(),20440));std::array<unsigned char,65536>b;udp::endpoint ep;
 for(;;){auto n=sock.receive_from(net::buffer(b),ep);auto t=now();std::lock_guard l(mx);
 if(raw.is_open()){uint32_t size=n;raw.write(reinterpret_cast<char*>(&t),8);raw.write(reinterpret_cast<char*>(&size),4);raw.write(reinterpret_cast<char*>(b.data()),n);}
 try{auto j=decode({b.data(),n});j["ReceivedMS"]=t;j["Sequence"]=++seq;latest=j;if(logfile.is_open())logfile<<j.dump()<<'\n';}catch(const std::exception&){}
 }}
void serve(tcp::socket sock){try{boost::beast::flat_buffer buf;http::request<http::string_body> q;http::read(sock,buf,q);std::string path(q.target());http::response<http::string_body> r{http::status::ok,q.version()};r.set(http::field::content_type,"application/json");r.keep_alive(false);
 {std::lock_guard l(mx);
 if(path=="/api/live")r.body()=J{{"sample",latest},{"recording",active}}.dump();
 else if(path=="/api/start"&&q.method()==http::verb::post){if(!active.empty())throw std::runtime_error("already recording");active=std::to_string(now());auto dir=fs::path("data")/active;fs::create_directories(dir);std::ofstream(dir/"setup.json")<<J::parse(q.body()).dump(2);raw.open(dir/"raw.bin",std::ios::binary);logfile.open(dir/"samples.jsonl");if(!raw||!logfile)throw std::runtime_error("cannot open recording");r.body()=J{{"id",active}}.dump();}
 else if(path=="/api/stop"&&q.method()==http::verb::post){raw.close();logfile.close();active.clear();r.body()="{}";}
 else if(path=="/api/sessions"){J a=J::array();for(auto& e:fs::directory_iterator("data"))if(e.is_directory()&&valid(e.path().filename().string())){auto id=e.path().filename().string();a.push_back(J{{"id",id},{"setup",J::parse(read(e.path()/"setup.json"))}});}r.body()=a.dump();}
 else if(path.starts_with("/api/session/")){auto id=path.substr(13);if(!valid(id))throw std::runtime_error("invalid id");if(id==active)logfile.flush();r.body()=read(fs::path("data")/id/"samples.jsonl");r.set(http::field::content_type,"application/x-ndjson");}
 else {fs::path p="frontend/dist";if(path=="/")p/="index.html";else if(path.starts_with("/assets/")&&path.find("..")==std::string::npos)p/=path.substr(1);else throw std::runtime_error("not found");if(!fs::is_regular_file(p))throw std::runtime_error("build frontend first");r.body()=read(p);r.set(http::field::content_type,p.extension()==".js"?"text/javascript":p.extension()==".css"?"text/css":"text/html; charset=utf-8");}
 }
 r.prepare_payload();http::write(sock,r);
 }catch(const std::exception& e){try{http::response<http::string_body> r{http::status::bad_request,11};r.body()=e.what();r.prepare_payload();http::write(sock,r);}catch(...){}}
}
int main(){fs::create_directories("data");std::thread(receive).detach();net::io_context io;tcp::acceptor a(io,{net::ip::make_address("127.0.0.1"),8080});std::cout<<"http://127.0.0.1:8080 UDP 20440\n";for(;;)serve(a.accept());}
