cmake_minimum_required(VERSION 3.22)

project(plastictree)

set(CMAKE_C_STANDARD 17)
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

if(CMAKE_SYSTEM_NAME STREQUAL "Linux")
    set(CPACK_PACKAGE_NAME plastictree)
    set(CPACK_PACKAGE_CONTACT "Plastic Tree <helloitshecker@users.noreply.github.com>")
    set(CPACK_PACKAGE_DESCRIPTION_SUMMARY "Music player and web interface for a personal library")
    set(CPACK_SET_DESTDIR ON)
    set(CPACK_INSTALL_PREFIX "/usr")
    set(CPACK_DEBIAN_PACKAGE_SHLIBDEPS ON)
    set(CPACK_DEBIAN_PACKAGE_DEPENDS "ffmpeg")
    set(CPACK_DEBIAN_FILE_NAME DEB-DEFAULT)
    install(FILES LICENSE DESTINATION share/doc/plastictree RENAME copyright)
    include(CPack)
endif()
