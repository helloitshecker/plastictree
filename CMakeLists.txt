cmake_minimum_required(VERSION 3.22)

project(plastictree)

set(CMAKE_C_STANDARD 23)
set(CMAKE_CXX_STANDARD 23)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include_directories(server)

add_subdirectory(server)

add_custom_target(run
    COMMAND server
    DEPENDS server
    WORKING_DIRECTORY ${CMAKE_SOURCE_DIR}
)
