find_package(Qt6 6.8 REQUIRED COMPONENTS Core Multimedia Concurrent Network)
find_package(Boost 1.81 CONFIG REQUIRED)
find_package(taglib 2 CONFIG REQUIRED)
set(CMAKE_AUTOMOC ON)
add_executable(server main.cpp player.cpp player.h web.cpp catalog.cpp collection.cpp analysis.cpp online.cpp
    integrations.cpp discord.cpp
    $<$<CONFIG:Debug>:debug.cpp>)
target_compile_definitions(server PRIVATE
    $<$<CONFIG:Debug>:PT_DEBUG>
    $<$<CONFIG:Debug>:PT_CLIENT_SOURCE="${PROJECT_SOURCE_DIR}/client">)
target_link_libraries(server PRIVATE Qt6::Core Qt6::Multimedia Qt6::Concurrent Qt6::Network Boost::headers TagLib::tag)
set_target_properties(server PROPERTIES OUTPUT_NAME plastictreed)
if(WIN32)
    target_sources(server PRIVATE windows.cpp)
    target_compile_definitions(server PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN _WIN32_WINNT=0x0A00)
    target_link_libraries(server PRIVATE windowsapp ws2_32)
    if(MSVC)
        target_compile_options(server PRIVATE /bigobj /utf-8)
    endif()
elseif(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    # Qt builds with protected data symbols cannot load executables that
    # copy Qt metaobjects into the executable's data segment.
    target_compile_options(server PRIVATE $<$<CXX_COMPILER_ID:GNU,Clang>:-fPIC>)
    find_package(Qt6 REQUIRED COMPONENTS DBus)
    target_sources(server PRIVATE mpris.cpp desktopscrobbler.cpp)
    target_link_libraries(server PRIVATE Qt6::DBus)
    install(SCRIPT "${PROJECT_SOURCE_DIR}/packaging/unit.cmake")
endif()
install(TARGETS server RUNTIME DESTINATION bin)
install(DIRECTORY "${PROJECT_SOURCE_DIR}/client" DESTINATION share/plastictree)
install(FILES "${PROJECT_SOURCE_DIR}/config.example.json" DESTINATION share/plastictree)
install(DIRECTORY "${PROJECT_SOURCE_DIR}/docs" DESTINATION share/doc/plastictree)
add_custom_target(client_files ALL
    COMMAND ${CMAKE_COMMAND} -E copy_directory "${PROJECT_SOURCE_DIR}/client" "$<TARGET_FILE_DIR:server>/client")
add_dependencies(server client_files)
