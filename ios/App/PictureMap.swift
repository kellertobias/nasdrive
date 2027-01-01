import MapKit
import SwiftUI

private final class PhotoPin: NSObject, MKAnnotation {
    let coordinate: CLLocationCoordinate2D
    let picture: Picture

    init(_ picture: Picture, _ coordinate: CLLocationCoordinate2D) {
        self.picture = picture
        self.coordinate = coordinate
    }
}

private struct StackPreview: View {
    let pictures: [Picture]

    var body: some View {
        ZStack {
            ForEach(Array(pictures.prefix(5).enumerated().reversed()), id: \.offset) { index, picture in
                Tile(picture: picture)
                    .frame(width: 48, height: 48)
                    .clipShape(RoundedRectangle(cornerRadius: 9))
                    .overlay(RoundedRectangle(cornerRadius: 9).stroke(.white, lineWidth: 3))
                    .shadow(radius: 2)
                    .rotationEffect(.degrees(Double(index) * 3))
                    .offset(x: CGFloat(index * 2), y: -CGFloat(index * 2))
            }
            if pictures.count > 1 {
                Text(String(pictures.count))
                    .font(.caption.bold()).foregroundStyle(.white)
                    .padding(.horizontal, 6).padding(.vertical, 3)
                    .background(.blue, in: Capsule())
                    .overlay(Capsule().stroke(.white, lineWidth: 2))
                    .offset(x: 18, y: 20)
            }
        }
    }
}

private final class StackAnnotationView: MKAnnotationView {
    weak var model: Library?
    private var preview: UIView?

    override func prepareForReuse() {
        super.prepareForReuse()
        preview?.removeFromSuperview()
        preview = nil
    }

    var pictures: [Picture] {
        if let pin = annotation as? PhotoPin { return [pin.picture] }
        let cluster = annotation as? MKClusterAnnotation
        return cluster?.memberAnnotations.compactMap { ($0 as? PhotoPin)?.picture } ?? []
    }

    override func prepareForDisplay() {
        super.prepareForDisplay()
        preview?.removeFromSuperview()
        guard let model else { return }
        let items = pictures
        let content = UIHostingConfiguration {
            StackPreview(pictures: items).environmentObject(model)
        }.margins(.all, 0).makeContentView()
        content.frame = bounds
        content.isUserInteractionEnabled = false
        addSubview(content)
        preview = content
        isAccessibilityElement = true
        accessibilityLabel = items.count == 1 ? "View 1 item at this location" : "View \(items.count) items at this location"
        accessibilityTraits = .button
    }
}

// Let MapKit group overlapping thumbnails as the visible region changes.
struct PictureMap: UIViewRepresentable {
    @EnvironmentObject var model: Library
    let items: [Picture]
    let choose: (PictureCity) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> MKMapView {
        let map = MKMapView()
        map.delegate = context.coordinator
        map.pointOfInterestFilter = .excludingAll
        map.register(StackAnnotationView.self, forAnnotationViewWithReuseIdentifier: "photo")
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let coordinator = context.coordinator
        coordinator.parent = self
        let points = items.compactMap { item in
            item.location.map { Position(path: item.path, latitude: $0.latitude, longitude: $0.longitude) }
        }
        guard points != coordinator.positions else { return }
        coordinator.positions = points
        map.removeAnnotations(map.annotations)
        let pins = items.compactMap { item in item.location.map { PhotoPin(item, $0) } }
        guard let first = pins.first else {
            map.setVisibleMapRect(.world, animated: false)
            return
        }
        map.addAnnotations(pins)
        if pins.allSatisfy({ $0.coordinate.latitude == first.coordinate.latitude &&
            $0.coordinate.longitude == first.coordinate.longitude }) {
            map.setRegion(MKCoordinateRegion(center: first.coordinate, latitudinalMeters: 3000,
                                            longitudinalMeters: 3000), animated: false)
        } else {
            map.showAnnotations(pins, animated: false)
        }
    }

    struct Position: Equatable {
        let path: String
        let latitude: Double
        let longitude: Double
    }

    @MainActor final class Coordinator: NSObject, MKMapViewDelegate {
        var parent: PictureMap
        var positions: [Position]?

        init(_ parent: PictureMap) { self.parent = parent }

        func mapView(_ map: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
            guard annotation is PhotoPin || annotation is MKClusterAnnotation else { return nil }
            let view = map.dequeueReusableAnnotationView(withIdentifier: "photo", for: annotation)
            view.bounds.size = CGSize(width: 72, height: 72)
            view.clusteringIdentifier = annotation is PhotoPin ? "pictures" : nil
            view.collisionMode = .rectangle
            view.displayPriority = .defaultHigh
            (view as? StackAnnotationView)?.model = parent.model
            return view
        }

        func mapView(_ map: MKMapView, didSelect view: MKAnnotationView) {
            guard let view = view as? StackAnnotationView else { return }
            map.deselectAnnotation(view.annotation, animated: false)
            let items = view.pictures
            guard let first = items.first else { return }
            parent.choose(PictureCity(id: first.path, name: "Location", paths: Set(items.map(\.path)), cover: first))
        }
    }
}
