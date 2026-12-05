#pragma once
#include <nlohmann/json.hpp>
#include <span>
#include <bit>
#include <cstdint>
#include <stdexcept>
#include <cmath>
#include <string>
using J=nlohmann::json;
inline J decode(std::span<const unsigned char> p){
 if(p.size()!=324) throw std::runtime_error("wrong packet size");
 size_t i=0; J j=J::object();
 auto u=[&](size_t n){uint32_t v=0;for(size_t k=0;k<n;k++)v|=uint32_t(p[i++])<<(8*k);return v;};
 auto f=[&](const std::string& n){float v=std::bit_cast<float>(u(4));j[n]=std::isfinite(v)?J(v):J(nullptr);};
 auto s=[&](const std::string& n){j[n]=std::bit_cast<int32_t>(u(4));};
 s("IsRaceOn");j["TimestampMS"]=u(4);
 for(auto n:{"EngineMaxRpm","EngineIdleRpm","CurrentEngineRpm","AccelerationX","AccelerationY","AccelerationZ","VelocityX","VelocityY","VelocityZ","AngularVelocityX","AngularVelocityY","AngularVelocityZ","Yaw","Pitch","Roll"})f(n);
 for(auto n:{"NormalizedSuspensionTravel","TireSlipRatio","WheelRotationSpeed","WheelOnRumbleStrip","WheelInPuddle","SurfaceRumble","TireSlipAngle","TireCombinedSlip","SuspensionTravelMeters"})
 for(auto w:{"FrontLeft","FrontRight","RearLeft","RearRight"}){
 std::string name=std::string(n)+w;
 if(std::string(n)=="WheelOnRumbleStrip"||std::string(n)=="WheelInPuddle")s(name);else f(name);}
 for(auto n:{"CarOrdinal","CarClass","CarPerformanceIndex","DrivetrainType","NumCylinders"})s(n);
 j["CarGroup"]=u(4);
 for(auto n:{"SmashableVelDiff","SmashableMass","PositionX","PositionY","PositionZ","Speed","Power","Torque"})f(n);
 for(auto w:{"FrontLeft","FrontRight","RearLeft","RearRight"})f(std::string("TireTemp")+w);
 for(auto n:{"Boost","Fuel","DistanceTraveled","BestLap","LastLap","CurrentLap","CurrentRaceTime"})f(n);
 j["LapNumber"]=u(2);
 for(auto n:{"RacePosition","Accel","Brake","Clutch","HandBrake","Gear"})j[n]=u(1);
 for(auto n:{"Steer","NormalizedDrivingLine","NormalizedAIBrakeDifference"})j[n]=std::bit_cast<int8_t>(uint8_t(u(1)));
 if(i!=323)throw std::logic_error("layout mismatch");return j;
}
