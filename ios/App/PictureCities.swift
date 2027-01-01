import CoreLocation
import Foundation

// Use the same offline gazetteer and 50 km cutoff as the web map. Group
// coordinates locally without sending photo locations to a geocoder.
private struct Place: Decodable, Hashable {
    let name: String
    let latitude: Double
    let longitude: Double

    init(from decoder: Decoder) throws {
        var row = try decoder.unkeyedContainer()
        name = try row.decode(String.self)
        latitude = try row.decode(Double.self)
        longitude = try row.decode(Double.self)
    }

    private static let bands: [Int: [Place]] = {
        guard let url = Bundle.main.url(forResource: "cities", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let places = try? JSONDecoder().decode([Place].self, from: data)
        else { return [:] }
        return Dictionary(grouping: places) { Int(floor($0.latitude)) }
    }()

    static func closest(_ lat: Double, _ lon: Double) -> Place? {
        let radians = Double.pi / 180
        let cosLat = cos(lat * radians)
        var best = pow(sin(50 / (2 * 6371.0)), 2)
        var match: Place?
        for band in Int(floor(lat - 0.5))...Int(floor(lat + 0.5)) {
            for place in bands[band] ?? [] where abs(lat - place.latitude) <= 0.5 {
                let x = sin((lon - place.longitude) * radians / 2)
                let y = sin((lat - place.latitude) * radians / 2)
                let distance = y * y + cosLat * cos(place.latitude * radians) * x * x
                if distance < best {
                    best = distance
                    match = place
                }
            }
        }
        return match
    }
}

struct PictureCity: Identifiable {
    let id: String
    let name: String
    var paths = Set<String>()
    var cover: Picture
    var score = 0.0

    static func ranked(_ items: [Picture], now: Date = Date()) -> [PictureCity] {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let today = calendar.dateComponents([.year, .month, .day], from: now)
        guard let year = today.year, let month = today.month, let day = today.day,
              let lastDay = calendar.range(of: .day, in: .month, for: now)?.count
        else { return [] }
        var groups = [Place: PictureCity]()
        for item in items {
            if Task.isCancelled { return [] }
            guard let point = item.location, let city = Place.closest(point.latitude, point.longitude) else { continue }
            let taken = item.cityCaptureTime.prefix(10).split(separator: "-")
            guard taken.count == 3, let y = Int(taken[0]), let m = Int(taken[1]), let d = Int(taken[2]) else { continue }
            let months = (year - y) * 12 + month - m - (day < min(d, lastDay) ? 1 : 0)
            if groups[city] == nil {
                groups[city] = PictureCity(id: "\(city.latitude),\(city.longitude)", name: city.name, cover: item)
            }
            groups[city]?.paths.insert(item.path)
            groups[city]?.score += pow(0.95, Double(max(0, months)))
            if let cover = groups[city]?.cover, item.cityCaptureTime > cover.cityCaptureTime {
                groups[city]?.cover = item
            }
        }
        let sorted = groups.values.sorted {
            if $0.score != $1.score { return $0.score > $1.score }
            if $0.paths.count != $1.paths.count { return $0.paths.count > $1.paths.count }
            return $0.name.localizedStandardCompare($1.name) == .orderedAscending
        }
        return Array(sorted.prefix(10))
    }
}

private extension Picture {
    var cityCaptureTime: String {
        if !captured.isEmpty { return captured }
        let day = path.hasPrefix("Pictures/") ? path.dropFirst(9) : path[...]
        return day.prefix(10).replacingOccurrences(of: "/", with: "-")
    }
}
