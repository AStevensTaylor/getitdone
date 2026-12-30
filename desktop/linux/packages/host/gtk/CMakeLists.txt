find_package(PkgConfig REQUIRED)
pkg_check_modules(GETITDONE_HOST_LIBS REQUIRED IMPORTED_TARGET libportal>=0.6 gdk-pixbuf-2.0 gtk4-x11 cairo-xlib x11)

add_library(getitdone_host STATIC HostModule.cpp HostPackage.cpp Screen.cpp)
target_include_directories(getitdone_host PUBLIC include)
target_link_libraries(getitdone_host PUBLIC rngtk::host PRIVATE react_codegen_GetItDoneHostSpec PkgConfig::GETITDONE_HOST_LIBS)
target_compile_options(getitdone_host PRIVATE -Wall)

# From the app's app.json, three folders up
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../../../app.json" GETITDONE_APP_JSON)
string(JSON GETITDONE_VERSION GET "${GETITDONE_APP_JSON}" version)
target_compile_definitions(getitdone_host PRIVATE GETITDONE_VERSION="${GETITDONE_VERSION}")
