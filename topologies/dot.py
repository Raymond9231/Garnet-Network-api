from network_api_baseline.core.template import create_template


def dot(*, latency: int = 1, bandwidth: int = 1):
    return create_template(
        name="dot_1",
        routers=["R0"],
        links=[],
        metadata={
            "family": "dot",
            "latency": latency,
            "bandwidth": bandwidth,
        },
    )
