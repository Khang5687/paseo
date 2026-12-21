Pod::Spec.new do |s|
  s.name = 'PaseoPencil'
  s.version = '0.1.0'
  s.summary = 'Apple Pencil double-tap for Paseo'
  s.description = 'Reports Apple Pencil double-taps to the photo editor'
  s.license = 'Apache-2.0'
  s.author = 'Paseo'
  s.homepage = 'https://paseo.sh'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.4'
  s.source = { :path => '.' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
